// Saved projects, groups and commands, kept in one JSON file in the app's data folder.
import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import {
  UNGROUPED,
  type AppConfig,
  type CommandDef,
  type CommandInput,
  type Group,
  type Layout,
  type Project,
  type ProjectInput
} from '../shared/types'

export interface FoundCommand {
  project: Project
  group: Group | null
  command: CommandDef
}

type Listener = (config: AppConfig) => void

export class Store {
  readonly file: string
  config: AppConfig
  private readonly listeners = new Set<Listener>()

  constructor(dir: string) {
    this.file = path.join(dir, 'commander.json')
    this.config = this.load()
  }

  onChange(listener: Listener): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  // ---- lookups

  project(projectId: string): Project {
    const project = this.config.projects.find((p) => p.id === projectId)
    if (!project) throw new Error('That project no longer exists.')
    return project
  }

  group(project: Project, groupId: string): Group {
    const group = project.groups.find((g) => g.id === groupId)
    if (!group) throw new Error('That group no longer exists.')
    return group
  }

  findCommand(commandId: string): FoundCommand | null {
    for (const project of this.config.projects) {
      const command = project.commands.find((c) => c.id === commandId)
      if (command) return { project, group: null, command }
      for (const group of project.groups) {
        const grouped = group.commands.find((c) => c.id === commandId)
        if (grouped) return { project, group, command: grouped }
      }
    }
    return null
  }

  allCommands(project: Project): CommandDef[] {
    return [...project.commands, ...project.groups.flatMap((g) => g.commands)]
  }

  /** The commands of one group, or the ungrouped ones for UNGROUPED. */
  commandsInGroup(projectId: string, groupId: string): CommandDef[] {
    const project = this.project(projectId)
    return groupId === UNGROUPED ? project.commands : this.group(project, groupId).commands
  }

  // ---- projects

  createProject(input: ProjectInput): string {
    const project: Project = { id: randomUUID(), ...cleanProjectInput(input), commands: [], groups: [] }
    this.config.projects.push(project)
    this.save()
    return project.id
  }

  updateProject(projectId: string, input: ProjectInput): void {
    Object.assign(this.project(projectId), cleanProjectInput(input))
    this.save()
  }

  deleteProject(projectId: string): void {
    this.config.projects = this.config.projects.filter((p) => p.id !== projectId)
    this.save()
  }

  reorderProjects(projectIds: string[]): void {
    const byId = new Map(this.config.projects.map((p) => [p.id, p]))
    const valid =
      Array.isArray(projectIds) &&
      projectIds.length === byId.size &&
      new Set(projectIds).size === projectIds.length &&
      projectIds.every((id) => byId.has(id))
    if (!valid) throw new Error('The project order is out of date. Try again.')
    this.config.projects = projectIds.map((id) => byId.get(id)!)
    this.save()
  }

  // ---- groups

  createGroup(projectId: string, name: string): string {
    const project = this.project(projectId)
    const group: Group = { id: randomUUID(), name: requireName(name, 'Enter a group name.'), collapsed: false, commands: [] }
    project.groups.push(group)
    this.save()
    return group.id
  }

  renameGroup(projectId: string, groupId: string, name: string): void {
    this.group(this.project(projectId), groupId).name = requireName(name, 'Enter a group name.')
    this.save()
  }

  setGroupCollapsed(projectId: string, groupId: string, collapsed: boolean): void {
    this.group(this.project(projectId), groupId).collapsed = collapsed === true
    this.save()
  }

  /** Removes the group; its commands move to the project's ungrouped list. */
  deleteGroup(projectId: string, groupId: string): void {
    const project = this.project(projectId)
    const group = this.group(project, groupId)
    project.commands.push(...group.commands)
    project.groups = project.groups.filter((g) => g !== group)
    this.save()
  }

  /** Applies a new order after a drag and drop. Every command and group must appear exactly once. */
  setLayout(projectId: string, layout: Layout): void {
    const project = this.project(projectId)
    const byId = new Map(this.allCommands(project).map((c) => [c.id, c]))
    const used = new Set<string>()
    const stale = (): Error => new Error('The list is out of date. Try again.')
    const take = (ids: unknown): CommandDef[] => {
      if (!Array.isArray(ids)) throw stale()
      return ids.map((id) => {
        const command = byId.get(id as string)
        if (!command || used.has(command.id)) throw stale()
        used.add(command.id)
        return command
      })
    }
    const groupsById = new Map(project.groups.map((g) => [g.id, g]))
    if (!Array.isArray(layout?.groups) || layout.groups.length !== groupsById.size) throw stale()
    const ungrouped = take(layout.commands)
    const groups = layout.groups.map((entry) => {
      const group = groupsById.get(entry?.id)
      if (!group) throw stale()
      groupsById.delete(entry.id)
      return { ...group, commands: take(entry.commandIds) }
    })
    if (used.size !== byId.size) throw stale()
    project.commands = ungrouped
    project.groups = groups
    this.save()
  }

  // ---- commands

  createCommand(projectId: string, groupId: string | null, input: CommandInput): string {
    const project = this.project(projectId)
    const command: CommandDef = { id: randomUUID(), ...cleanCommandInput(input) }
    this.listFor(project, groupId).push(command)
    this.save()
    return command.id
  }

  updateCommand(projectId: string, commandId: string, input: CommandInput): void {
    Object.assign(this.commandIn(projectId, commandId).command, cleanCommandInput(input))
    this.save()
  }

  /** Moves a command to the end of another group (or to the ungrouped list for null). */
  moveCommand(projectId: string, commandId: string, groupId: string | null): void {
    const { project, group, command } = this.commandIn(projectId, commandId)
    if ((group?.id ?? null) === (groupId === UNGROUPED ? null : groupId)) return
    const target = this.listFor(project, groupId)
    const source = group ? group.commands : project.commands
    source.splice(source.indexOf(command), 1)
    target.push(command)
    this.save()
  }

  deleteCommand(projectId: string, commandId: string): void {
    const { project, group, command } = this.commandIn(projectId, commandId)
    const source = group ? group.commands : project.commands
    source.splice(source.indexOf(command), 1)
    this.save()
  }

  // ---- internals

  private commandIn(projectId: string, commandId: string): FoundCommand {
    const found = this.findCommand(commandId)
    if (!found || found.project.id !== projectId) throw new Error('That command no longer exists.')
    return found
  }

  private listFor(project: Project, groupId: string | null): CommandDef[] {
    if (groupId === null || groupId === UNGROUPED) return project.commands
    return this.group(project, groupId).commands
  }

  private load(): AppConfig {
    let text: string
    try {
      text = fs.readFileSync(this.file, 'utf8')
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return emptyConfig()
      throw err
    }
    try {
      return normalizeConfig(JSON.parse(text))
    } catch (err) {
      // Keep the unreadable file next to the new one so nothing is lost.
      const backup = `${this.file}.unreadable-${Date.now()}`
      fs.copyFileSync(this.file, backup)
      console.error(`Could not read ${this.file} (${(err as Error).message}); saved a copy as ${backup}`)
      return emptyConfig()
    }
  }

  private save(): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true })
    const json = JSON.stringify(this.config, null, 2)
    const tmp = `${this.file}.tmp`
    try {
      fs.writeFileSync(tmp, json, 'utf8')
      fs.renameSync(tmp, this.file)
    } catch {
      // Renaming can fail on Windows while another program has the file open.
      fs.writeFileSync(this.file, json, 'utf8')
    }
    for (const listener of this.listeners) listener(this.config)
  }
}

function emptyConfig(): AppConfig {
  return { version: 1, projects: [] }
}

function requireName(value: unknown, message: string): string {
  const name = typeof value === 'string' ? value.trim() : ''
  if (!name) throw new Error(message)
  return name
}

function isDirectory(folder: string): boolean {
  try {
    return fs.statSync(folder).isDirectory()
  } catch {
    return false
  }
}

function cleanProjectInput(input: ProjectInput): ProjectInput {
  const folder = typeof input?.path === 'string' ? input.path.trim() : ''
  if (!folder) throw new Error('Choose the project folder.')
  const resolved = path.resolve(folder)
  if (!isDirectory(resolved)) throw new Error(`Folder not found: ${resolved}`)
  const name = typeof input.name === 'string' && input.name.trim() ? input.name.trim() : path.basename(resolved)
  return { name, path: resolved }
}

function cleanEnv(value: unknown): Record<string, string> {
  const env: Record<string, string> = {}
  if (value && typeof value === 'object') {
    for (const [rawKey, rawValue] of Object.entries(value)) {
      const key = rawKey.trim()
      if (key && !key.includes('=') && rawValue !== undefined && rawValue !== null) env[key] = String(rawValue)
    }
  }
  return env
}

function cleanCommandInput(input: CommandInput): CommandInput {
  const command = typeof input?.command === 'string' ? input.command.trim() : ''
  if (!command) throw new Error('Enter the command to run.')
  const name = typeof input.name === 'string' && input.name.trim() ? input.name.trim() : command
  return {
    name,
    command,
    workingDir: typeof input.workingDir === 'string' ? input.workingDir.trim() : '',
    env: cleanEnv(input.env),
    autoStart: input.autoStart !== false,
    autoRestart: input.autoRestart === true
  }
}

/** Accepts a hand-edited or older file: fills in defaults and drops anything unusable. */
function normalizeConfig(raw: unknown): AppConfig {
  const seen = new Set<string>()
  const uniqueId = (value: unknown): string => {
    let id = typeof value === 'string' && value ? value : randomUUID()
    if (seen.has(id)) id = randomUUID()
    seen.add(id)
    return id
  }
  const asObject = (value: unknown): Record<string, unknown> | null =>
    value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null

  const commands = (list: unknown): CommandDef[] => {
    if (!Array.isArray(list)) return []
    const result: CommandDef[] = []
    for (const item of list) {
      const c = asObject(item)
      const command = typeof c?.command === 'string' ? c.command.trim() : ''
      if (!c || !command) continue
      result.push({
        id: uniqueId(c.id),
        name: typeof c.name === 'string' && c.name.trim() ? c.name.trim() : command,
        command,
        workingDir: typeof c.workingDir === 'string' ? c.workingDir : '',
        env: cleanEnv(c.env),
        autoStart: c.autoStart !== false,
        autoRestart: c.autoRestart === true
      })
    }
    return result
  }

  const projects: Project[] = []
  const rawProjects = asObject(raw)?.projects
  for (const item of Array.isArray(rawProjects) ? rawProjects : []) {
    const p = asObject(item)
    if (!p || typeof p.path !== 'string' || !p.path.trim()) continue
    const groups: Group[] = []
    for (const g of Array.isArray(p.groups) ? p.groups : []) {
      const group = asObject(g)
      if (!group) continue
      groups.push({
        id: uniqueId(group.id),
        name: typeof group.name === 'string' && group.name.trim() ? group.name.trim() : 'Group',
        collapsed: group.collapsed === true,
        commands: commands(group.commands)
      })
    }
    projects.push({
      id: uniqueId(p.id),
      name: typeof p.name === 'string' && p.name.trim() ? p.name.trim() : path.basename(p.path),
      path: p.path,
      commands: commands(p.commands),
      groups
    })
  }
  return { version: 1, projects }
}
