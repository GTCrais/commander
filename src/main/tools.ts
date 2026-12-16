// The tools AI agents get over MCP: see projects, groups and commands with their status and output,
// create commands, and start, stop and restart commands or whole groups. Everything goes through the
// same store and process manager as the window, so the window shows what an agent does as it happens.
import fs from 'node:fs'
import path from 'node:path'
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { z } from 'zod'
import { UNGROUPED, type CommandDef, type Group, type Project } from '../shared/types'
import { ANSI, type ProcessManager } from './processes'
import type { Store } from './store'

export const INSTRUCTIONS = [
  "Commander runs the developer's long-running project commands (dev servers, queue workers, schedulers, tunnels), sorted into groups, each in its own terminal.",
  'Call list_commands with your working directory as `project` to see the commands of the project you are working in.',
  'Groups hold commands that restart together: after changing queue job code, for example, restart_group the queue workers instead of restarting each worker.',
  'After starting or restarting a command, check its output with get_command: errors show up there.',
  "Commands keep running after your session ends, and the developer sees them in Commander's window."
].join(' ')

const STATUS_HELP =
  'Status is one of: running; stopping (asked to stop, not gone yet); stopped (not running, or stopped on purpose); ' +
  'exited (finished on its own with code 0); crashed (exited with another code, or could not start). ' +
  '`restart_in` means an automatic restart is scheduled.'

/** How long start and restart wait before answering, to catch commands that fail right away. */
const SETTLE_MS = 1000
/** node-pty on Windows reports an exit about a second after the process has ended. */
const EXIT_REPORT_MS = 1500
const DEFAULT_OUTPUT_LINES = 50
const MAX_OUTPUT_LINES = 1000

const caseInsensitivePaths = process.platform === 'win32' || process.platform === 'darwin'

interface Located {
  project: Project
  group: Group | null
  command: CommandDef
}

interface FoundGroup {
  project: Project
  /** null: the project's commands that are in no group. */
  group: Group | null
  commands: CommandDef[]
}

export function registerTools(server: McpServer, store: Store, procs: ProcessManager): void {
  const projectRef = z
    .string()
    .describe('Project id, name or folder. Any folder inside the project works too, so you can pass your working directory.')
  const commandRef = z.string().describe('Command id, name or exact command line, as shown by list_commands.')
  const projectScope = z
    .string()
    .optional()
    .describe('Only look in this project (id, name or folder). Needed when several projects have a command with that name.')
  const groupRef = z
    .string()
    .describe('Group id or name, as shown by list_commands. "Ungrouped" means the project\'s commands that are in no group.')
  const groupScope = z
    .string()
    .optional()
    .describe('The project (id, name or folder). Needed when several projects have a group with that name, and for "Ungrouped".')

  server.registerTool(
    'list_projects',
    {
      title: 'List projects',
      description: "List Commander's projects with their folders and command groups, and how many commands are running.",
      annotations: { readOnlyHint: true, openWorldHint: false }
    },
    () => json(store.config.projects.map((project) => projectSummary(project, procs)))
  )

  server.registerTool(
    'list_commands',
    {
      title: 'List commands',
      description: `List the commands of one project, or of all projects, by group, with their status. ${STATUS_HELP}`,
      inputSchema: { project: projectRef.optional().describe('Project id, name or folder (a folder inside it works too). Leave out for all projects.') },
      annotations: { readOnlyHint: true, openWorldHint: false }
    },
    ({ project }) => {
      const projects = project?.trim() ? [findProject(store, project)] : store.config.projects
      return json(projects.map((p) => projectDetail(p, procs)))
    }
  )

  server.registerTool(
    'get_command',
    {
      title: 'Get command',
      description: `Show one command's settings, status and recent output as plain text. ${STATUS_HELP}`,
      inputSchema: {
        command: commandRef,
        project: projectScope,
        output_lines: z
          .number()
          .int()
          .min(0)
          .max(MAX_OUTPUT_LINES)
          .optional()
          .describe(`How many of the last output lines to include (default ${DEFAULT_OUTPUT_LINES}, 0 for none).`)
      },
      annotations: { readOnlyHint: true, openWorldHint: false }
    },
    ({ command, project, output_lines }) => {
      const found = findCommand(store, command, project)
      const lines = output_lines ?? DEFAULT_OUTPUT_LINES
      const parts = [JSON.stringify(commandDetail(found, procs))]
      if (lines > 0) parts.push(outputSection(procs, found.command.id, lines))
      return text(...parts)
    }
  )

  server.registerTool(
    'create_command',
    {
      title: 'Create command',
      description:
        'Add a command to a project. It is saved but not started: call start_command to run it. ' +
        'Commands run through cmd.exe on Windows and the login shell on macOS.',
      inputSchema: {
        project: projectRef,
        command: z.string().describe('The command line, e.g. "php artisan queue:work --queue=emails".'),
        name: z.string().optional().describe('Short display name. Defaults to the command line. Must be unique in the project.'),
        group: z
          .string()
          .optional()
          .describe('Group id or name. If the project has no group with this name, the group is created. Leave out for no group.'),
        working_dir: z
          .string()
          .optional()
          .describe('Folder to run in, relative to the project folder or absolute. Defaults to the project folder.'),
        env: z.record(z.string(), z.string()).optional().describe('Extra environment variables.'),
        auto_start: z
          .boolean()
          .optional()
          .describe("Start it with the project's Start button (default true). Use false for one-off commands like migrations."),
        auto_restart: z
          .boolean()
          .optional()
          .describe('Start it again whenever it exits on its own (default false). Good for queue workers.')
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false }
    },
    ({ project, command, name, group, working_dir, env, auto_start, auto_restart }) => {
      const target = findProject(store, project)
      const line = command.trim()
      if (!line) throw new Error('Enter the command to run.')
      const displayName = name?.trim() || line
      const clash = locate([target]).find((l) => l.command.name.toLowerCase() === displayName.toLowerCase())
      if (clash) {
        throw new Error(`${target.name} already has a command named "${clash.command.name}" (id ${clash.command.id}). Choose another name.`)
      }
      const workingDir = working_dir?.trim() ?? ''
      const folder = path.resolve(target.path, workingDir || '.')
      if (!isDirectory(folder)) throw new Error(`Folder not found: ${folder}`)

      let groupId: string | null = null
      let note: string | undefined
      if (group?.trim()) {
        const existing = findGroup(target, group)
        if (existing === 'ungrouped') groupId = null
        else if (existing) groupId = existing.id
        else {
          groupId = store.createGroup(target.id, group)
          note = `Created the group "${group.trim()}".`
        }
      }
      const id = store.createCommand(target.id, groupId, {
        name: displayName,
        command: line,
        workingDir,
        env: env ?? {},
        autoStart: auto_start ?? true,
        autoRestart: auto_restart ?? false
      })
      const created = store.findCommand(id)
      if (!created) throw new Error('The command was not saved.')
      return json({ ...commandDetail(created, procs), ...(note ? { note } : {}) })
    }
  )

  server.registerTool(
    'start_command',
    {
      title: 'Start command',
      description:
        'Start a command. Answers about a second later with its status and the output it printed so far. ' +
        'Starting a command that is already running does nothing.',
      inputSchema: { command: commandRef, project: projectScope },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false }
    },
    async ({ command, project }) => {
      const found = findCommand(store, command, project)
      const id = found.command.id
      if (procs.isActive(id)) {
        const stopping = procs.info(id).status === 'stopping'
        return json({
          ...commandDetail(found, procs),
          note: stopping ? 'It is still stopping. Try again in a moment.' : 'It was already running.'
        })
      }
      const since = procs.outputEnd(id)
      procs.start(id)
      await settle(procs, id)
      return text(JSON.stringify(commandDetail(found, procs)), outputSection(procs, id, DEFAULT_OUTPUT_LINES, since))
    }
  )

  server.registerTool(
    'stop_command',
    {
      title: 'Stop command',
      description:
        'Stop a command: Commander sends Ctrl+C and, if it is still running 3 seconds later, kills its process tree. ' +
        'Also cancels a scheduled automatic restart. Answers once it has stopped.',
      inputSchema: { command: commandRef, project: projectScope },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false }
    },
    async ({ command, project }) => {
      const found = findCommand(store, command, project)
      const id = found.command.id
      const wasRunning = procs.isActive(id) || procs.info(id).restartAt !== null
      await procs.stop(id)
      return json({ ...commandDetail(found, procs), ...(wasRunning ? {} : { note: 'It was not running.' }) })
    }
  )

  server.registerTool(
    'restart_command',
    {
      title: 'Restart command',
      description:
        'Stop a command if it is running, then start it again. Answers about a second after the start with its status ' +
        'and the output it printed since the restart.',
      inputSchema: { command: commandRef, project: projectScope },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false }
    },
    async ({ command, project }) => {
      const found = findCommand(store, command, project)
      const id = found.command.id
      const since = procs.outputEnd(id)
      await procs.restart(id)
      await settle(procs, id)
      return text(JSON.stringify(commandDetail(found, procs)), outputSection(procs, id, DEFAULT_OUTPUT_LINES, since))
    }
  )

  // ---- groups: the same as the group buttons in Commander's window

  server.registerTool(
    'start_group',
    {
      title: 'Start group',
      description:
        "Start every command in a group that isn't running. Answers about a second later with each command's status, " +
        'plus the output of any command that stopped right away.',
      inputSchema: { group: groupRef, project: groupScope },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false }
    },
    async ({ group, project }) => {
      const found = findGroupIn(store, group, project)
      const targets = found.commands.filter((c) => !procs.isActive(c.id))
      const since = new Map(targets.map((c) => [c.id, procs.outputEnd(c.id)]))
      for (const command of targets) procs.start(command.id)
      await Promise.all(targets.map((c) => settle(procs, c.id)))
      const note = !found.commands.length
        ? 'The group has no commands.'
        : !targets.length
          ? 'Everything in it was already running.'
          : undefined
      return groupResult(found, procs, { started: targets.map((c) => c.name) }, note, since)
    }
  )

  server.registerTool(
    'stop_group',
    {
      title: 'Stop group',
      description:
        'Stop every command in a group (Ctrl+C, then the process tree is killed if still running 3 seconds later), ' +
        'and cancel scheduled automatic restarts. Answers once they have stopped.',
      inputSchema: { group: groupRef, project: groupScope },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false }
    },
    async ({ group, project }) => {
      const found = findGroupIn(store, group, project)
      const running = found.commands.filter((c) => procs.isActive(c.id) || procs.info(c.id).restartAt !== null)
      await Promise.all(found.commands.map((c) => procs.stop(c.id)))
      return groupResult(found, procs, { stopped: running.map((c) => c.name) }, running.length ? undefined : 'Nothing in it was running.')
    }
  )

  server.registerTool(
    'restart_group',
    {
      title: 'Restart group',
      description:
        "Restart a group's running and crashed commands (and those waiting to restart automatically). " +
        'Commands that were stopped on purpose stay stopped, and other groups are not touched. ' +
        "Answers about a second after the restart with each command's status, plus the output of any command that stopped right away.",
      inputSchema: { group: groupRef, project: groupScope },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false }
    },
    async ({ group, project }) => {
      const found = findGroupIn(store, group, project)
      const targets = found.commands.filter((c) => procs.isRestartable(c.id))
      const since = new Map(targets.map((c) => [c.id, procs.outputEnd(c.id)]))
      await Promise.all(targets.map((c) => procs.restart(c.id)))
      await Promise.all(targets.map((c) => settle(procs, c.id)))
      const note = targets.length
        ? undefined
        : 'Nothing in it was running or crashed, so nothing was restarted. Use start_group to start it.'
      return groupResult(found, procs, { restarted: targets.map((c) => c.name) }, note, since)
    }
  )
}

// ---- lookups

function findProject(store: Store, ref: string): Project {
  const value = ref.trim()
  const projects = store.config.projects
  const byId = projects.find((p) => p.id === value)
  if (byId) return byId
  const byName = projects.filter((p) => p.name.toLowerCase() === value.toLowerCase())
  if (byName.length === 1) return byName[0]
  if (byName.length > 1) throw new Error(`Several projects are named "${value}". Use the project id or folder instead.`)

  const native = nativePath(value)
  if (path.isAbsolute(native)) {
    // The project whose folder is, or contains, the given folder. Nested projects: the deepest wins.
    const target = comparablePath(native)
    let best: Project | null = null
    let bestLength = -1
    for (const project of projects) {
      const root = comparablePath(project.path)
      const inside = target === root || target.startsWith(root.endsWith(path.sep) ? root : root + path.sep)
      if (inside && root.length > bestLength) {
        best = project
        bestLength = root.length
      }
    }
    if (best) return best
  }
  const known = projects.map((p) => `${p.name} (${p.path})`).join('; ')
  throw new Error(`No project matches "${value}". Projects: ${known || 'none yet'}.`)
}

function findGroup(project: Project, ref: string): Group | 'ungrouped' | null {
  const value = ref.trim()
  if (value === UNGROUPED || value.toLowerCase() === 'ungrouped') return 'ungrouped'
  const byId = project.groups.find((g) => g.id === value)
  if (byId) return byId
  const byName = project.groups.filter((g) => g.name.toLowerCase() === value.toLowerCase())
  if (byName.length > 1) throw new Error(`${project.name} has several groups named "${value}". Use the group id.`)
  return byName[0] ?? null
}

/** A group in any project (or in the given one), or a project's ungrouped commands. */
function findGroupIn(store: Store, ref: string, projectRef?: string): FoundGroup {
  const value = ref.trim()
  const scope = projectRef?.trim() ? [findProject(store, projectRef)] : store.config.projects
  if (value === UNGROUPED || value.toLowerCase() === 'ungrouped') {
    if (scope.length !== 1) throw new Error('Pass the project too: each project has its own ungrouped commands.')
    return { project: scope[0], group: null, commands: scope[0].commands }
  }
  const all = scope.flatMap((project) => project.groups.map((group) => ({ project, group, commands: group.commands })))
  const byId = all.find((g) => g.group.id === value)
  if (byId) return byId
  const byName = all.filter((g) => g.group.name.toLowerCase() === value.toLowerCase())
  if (byName.length === 1) return byName[0]
  if (byName.length > 1) {
    const which = byName.map((g) => `${g.group.name} in ${g.project.name} (id ${g.group.id})`).join('; ')
    throw new Error(`"${value}" matches several groups: ${which}. Pass the group id${scope.length > 1 ? ' or the project' : ''}.`)
  }
  const known = all.map((g) => (scope.length === 1 ? g.group.name : `${g.group.name} (${g.project.name})`)).join('; ')
  const where = scope.length === 1 ? ` in ${scope[0].name}` : ''
  throw new Error(`No group matches "${value}"${where}. Groups: ${known || 'none'}.`)
}

function findCommand(store: Store, ref: string, projectRef?: string): Located {
  const value = ref.trim()
  const scope = projectRef?.trim() ? [findProject(store, projectRef)] : store.config.projects
  const all = locate(scope)
  const byId = all.find((l) => l.command.id === value)
  if (byId) return byId
  const lower = value.toLowerCase()
  const byName = all.filter((l) => l.command.name.toLowerCase() === lower)
  const byLine = all.filter((l) => l.command.command.toLowerCase() === lower)
  for (const matches of [byName, byLine]) {
    if (matches.length === 1) return matches[0]
    if (matches.length > 1) {
      const which = matches.map(describe).join('; ')
      throw new Error(`"${value}" matches several commands: ${which}. Pass the command id${scope.length > 1 ? ' or the project' : ''}.`)
    }
  }
  const where = scope.length === 1 ? ` in ${scope[0].name}` : ''
  throw new Error(`No command matches "${value}"${where}. Call list_commands to see the commands.`)
}

function locate(projects: Project[]): Located[] {
  return projects.flatMap((project) => [
    ...project.commands.map((command) => ({ project, group: null, command })),
    ...project.groups.flatMap((group) => group.commands.map((command) => ({ project, group, command })))
  ])
}

function describe(found: Located): string {
  const where = found.group ? `${found.project.name} / ${found.group.name}` : found.project.name
  return `${found.command.name} in ${where} (id ${found.command.id})`
}

/** Git Bash and MSYS write C:\Users as /c/Users. */
function nativePath(value: string): string {
  if (process.platform === 'win32') {
    const msys = /^\/([a-zA-Z])(\/.*)?$/.exec(value)
    if (msys) return `${msys[1]}:${msys[2] ?? '/'}`
  }
  return value
}

function comparablePath(value: string): string {
  const resolved = path.resolve(value)
  return caseInsensitivePaths ? resolved.toLowerCase() : resolved
}

function isDirectory(folder: string): boolean {
  try {
    return fs.statSync(folder).isDirectory()
  } catch {
    return false
  }
}

// ---- views

function projectSummary(project: Project, procs: ProcessManager): Record<string, unknown> {
  const all = [...project.commands, ...project.groups.flatMap((g) => g.commands)]
  return {
    id: project.id,
    name: project.name,
    folder: project.path,
    groups: project.groups.map((g) => ({ id: g.id, name: g.name, commands: g.commands.length, running: runningCount(g.commands, procs) })),
    ungrouped_commands: project.commands.length,
    commands: all.length,
    running: runningCount(all, procs)
  }
}

function projectDetail(project: Project, procs: ProcessManager): Record<string, unknown> {
  return {
    id: project.id,
    name: project.name,
    folder: project.path,
    groups: project.groups.map((g) => ({ id: g.id, name: g.name, commands: g.commands.map((c) => commandStatus(c, procs)) })),
    ungrouped: project.commands.map((c) => commandStatus(c, procs))
  }
}

function runningCount(commands: CommandDef[], procs: ProcessManager): number {
  return commands.filter((c) => procs.isActive(c.id)).length
}

function commandStatus(command: CommandDef, procs: ProcessManager): Record<string, unknown> {
  const info = procs.info(command.id)
  const now = Date.now()
  const view: Record<string, unknown> = { id: command.id, name: command.name, command: command.command, status: info.status }
  if (info.pid !== null) view.pid = info.pid
  if (info.startedAt !== null && (info.status === 'running' || info.status === 'stopping')) {
    view.uptime = duration(now - info.startedAt)
  }
  if ((info.status === 'exited' || info.status === 'crashed') && info.exitCode !== null) view.exit_code = info.exitCode
  if (info.restartAt !== null) view.restart_in = duration(info.restartAt - now)
  if (command.workingDir) view.working_dir = command.workingDir
  view.auto_start = command.autoStart
  view.auto_restart = command.autoRestart
  return view
}

function commandDetail(found: Located, procs: ProcessManager): Record<string, unknown> {
  const { project, group, command } = found
  const info = procs.info(command.id)
  return {
    ...commandStatus(command, procs),
    project: { id: project.id, name: project.name },
    group: group ? { id: group.id, name: group.name } : null,
    folder: path.resolve(project.path, command.workingDir || '.'),
    env: command.env,
    started_at: isoTime(info.startedAt),
    ended_at: info.status === 'running' || info.status === 'stopping' ? null : isoTime(info.endedAt)
  }
}

/**
 * What a group tool answers: the group with each command's status. `since` holds where each started
 * command's output began; commands among them that are no longer running get their output added.
 */
function groupResult(
  found: FoundGroup,
  procs: ProcessManager,
  fields: Record<string, unknown>,
  note?: string,
  since?: Map<string, number>
): CallToolResult {
  const view = {
    project: { id: found.project.id, name: found.project.name },
    group: found.group ? { id: found.group.id, name: found.group.name } : { id: null, name: 'Ungrouped' },
    ...fields,
    commands: found.commands.map((c) => commandStatus(c, procs)),
    ...(note ? { note } : {})
  }
  const parts = [JSON.stringify(view)]
  for (const [id, end] of since ?? []) {
    const command = found.commands.find((c) => c.id === id)
    if (command && !procs.isActive(id)) parts.push(`${command.name} — ${outputSection(procs, id, 20, end)}`)
  }
  return text(...parts)
}

// ---- output

/** Recent output as plain text, or only what was printed after `since` (an outputEnd position). */
function outputSection(procs: ProcessManager, commandId: string, maxLines: number, since?: number): string {
  const wanted = since === undefined ? Infinity : Math.max(0, procs.outputEnd(commandId) - since)
  // Enough characters for the lines asked for, without converting megabytes of old output.
  const budget = Math.min(wanted, Math.max(20_000, maxLines * 1_000))
  let raw = budget > 0 ? procs.recentOutput(commandId, budget) : ''
  if (raw.length === budget && budget < wanted) {
    // The cut may have landed inside a line or an escape code: start at the next full line.
    const lineBreak = raw.indexOf('\n')
    raw = lineBreak === -1 ? '' : raw.slice(lineBreak + 1)
  }
  const lines = plainLines(raw, maxLines)
  const label = since === undefined ? `Recent output (up to ${maxLines} lines):` : 'Output since this start:'
  return lines ? `${label}\n${lines}` : since === undefined ? 'No output yet.' : 'No output yet since this start.'
}

/** Terminal output as plain lines: no colours or cursor codes, and redrawn lines (progress bars) as last drawn. */
export function plainLines(raw: string, maxLines: number): string {
  const lines = raw
    .replace(ANSI, '')
    .split('\n')
    .map((line) => {
      const trimmed = line.replace(/\r+$/, '')
      return trimmed
        .slice(trimmed.lastIndexOf('\r') + 1)
        .replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '')
        .trimEnd()
    })
  while (lines.length > 0 && lines[lines.length - 1] === '') lines.pop()
  return lines.slice(-maxLines).join('\n')
}

// ---- helpers

/**
 * Waits up to SETTLE_MS while the command is running, so a command that fails at once is reported as such.
 * If its process is already gone, waits a little longer for the exit to be reported, to give the exit code.
 */
async function settle(procs: ProcessManager, commandId: string): Promise<void> {
  let deadline = Date.now() + SETTLE_MS
  let ended = false
  while (Date.now() < deadline && procs.info(commandId).status === 'running') {
    const pid = procs.info(commandId).pid
    if (!ended && pid !== null && !processExists(pid)) {
      ended = true
      deadline = Date.now() + EXIT_REPORT_MS
    }
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
}

function processExists(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    // EPERM: it exists, but belongs to someone else.
    return (err as NodeJS.ErrnoException).code === 'EPERM'
  }
}

function duration(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000))
  const days = Math.floor(total / 86_400)
  const hours = Math.floor((total % 86_400) / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const parts: string[] = []
  if (days) parts.push(`${days}d`)
  if (days || hours) parts.push(`${hours}h`)
  if (days || hours || minutes) parts.push(`${minutes}m`)
  parts.push(`${total % 60}s`)
  return parts.join(' ')
}

function isoTime(ms: number | null): string | null {
  return ms === null ? null : new Date(ms).toISOString()
}

function json(value: unknown): CallToolResult {
  return text(JSON.stringify(value))
}

function text(...parts: string[]): CallToolResult {
  return { content: parts.map((part) => ({ type: 'text' as const, text: part })) }
}
