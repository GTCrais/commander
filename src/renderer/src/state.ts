// UI state: a copy of the saved config and process statuses, kept in sync by events from the main process.
import { computed, reactive, ref } from 'vue'
import type { AppConfig, CommandDef, Group, McpStatus, Project, RunInfo, RunStatus } from '../../shared/types'

export const api = window.api

export const state = reactive({
  ready: false,
  config: { version: 1, projects: [] } as AppConfig,
  runtime: {} as Record<string, RunInfo>,
  selectedProjectId: null as string | null,
  selectedCommandId: null as string | null,
  platform: '',
  osBuild: 0,
  /** True while a command is being dragged, to reveal the "Ungrouped" drop area. */
  draggingCommand: false,
  /** The MCP server agents connect to. */
  mcp: null as McpStatus | null
})

/** Ticks every second, for countdowns like "restarting in 3s". */
export const now = ref(Date.now())
window.setInterval(() => (now.value = Date.now()), 1000)

const IDLE: RunInfo = { status: 'stopped', pid: null, exitCode: null, startedAt: null, endedAt: null, restartAt: null }

export function runInfo(commandId: string): RunInfo {
  return state.runtime[commandId] ?? IDLE
}

export function isActive(status: RunStatus): boolean {
  return status === 'running' || status === 'stopping'
}

/** Mirrors the main process: a group restart covers running, crashed and waiting-to-restart commands. */
export function isRestartable(info: RunInfo): boolean {
  return isActive(info.status) || info.status === 'crashed' || info.restartAt !== null
}

export function findProject(projectId: string | null): Project | null {
  return state.config.projects.find((p) => p.id === projectId) ?? null
}

export function allCommands(project: Project): CommandDef[] {
  return [...project.commands, ...project.groups.flatMap((g) => g.commands)]
}

export function findCommandIn(project: Project, commandId: string): CommandDef | null {
  return allCommands(project).find((c) => c.id === commandId) ?? null
}

export function groupOf(project: Project, commandId: string): Group | null {
  return project.groups.find((g) => g.commands.some((c) => c.id === commandId)) ?? null
}

export const currentProject = computed(() => findProject(state.selectedProjectId))

export const currentCommand = computed(() => {
  const project = currentProject.value
  return project && state.selectedCommandId ? findCommandIn(project, state.selectedCommandId) : null
})

export type Tone = 'idle' | 'running' | 'crashed'

export interface Summary {
  running: number
  total: number
  tone: Tone
}

export function summarize(commands: CommandDef[]): Summary {
  let running = 0
  let crashed = 0
  for (const command of commands) {
    const status = runInfo(command.id).status
    if (isActive(status)) running++
    else if (status === 'crashed') crashed++
  }
  return { running, total: commands.length, tone: crashed ? 'crashed' : running ? 'running' : 'idle' }
}

// ---- selection, remembered between sessions

const SELECTION_KEY = 'commander.selection'

interface SavedSelection {
  projectId: string | null
  commandByProject: Record<string, string>
}

const saved: SavedSelection = loadSelection()

function loadSelection(): SavedSelection {
  try {
    const value = JSON.parse(localStorage.getItem(SELECTION_KEY) ?? 'null')
    if (value && typeof value === 'object') {
      return {
        projectId: typeof value.projectId === 'string' ? value.projectId : null,
        commandByProject: value.commandByProject && typeof value.commandByProject === 'object' ? value.commandByProject : {}
      }
    }
  } catch {
    // Start fresh.
  }
  return { projectId: null, commandByProject: {} }
}

function persistSelection(): void {
  saved.projectId = state.selectedProjectId
  localStorage.setItem(SELECTION_KEY, JSON.stringify(saved))
}

export function selectProject(projectId: string | null): void {
  const project = findProject(projectId)
  state.selectedProjectId = project?.id ?? null
  if (project) {
    const commands = allCommands(project)
    const remembered = saved.commandByProject[project.id]
    state.selectedCommandId = commands.find((c) => c.id === remembered)?.id ?? commands[0]?.id ?? null
  } else {
    state.selectedCommandId = null
  }
  persistSelection()
}

export function selectCommand(commandId: string | null): void {
  state.selectedCommandId = commandId
  if (state.selectedProjectId && commandId) saved.commandByProject[state.selectedProjectId] = commandId
  persistSelection()
}

/** After the config changes: keep the selection valid. */
function fixSelection(): void {
  const project = findProject(state.selectedProjectId)
  if (!project) {
    selectProject(state.config.projects[0]?.id ?? null)
    return
  }
  const commands = allCommands(project)
  if (!state.selectedCommandId || !commands.some((c) => c.id === state.selectedCommandId)) {
    state.selectedCommandId = commands[0]?.id ?? null
  }
}

export async function init(): Promise<void> {
  let configEvent = false
  api.onConfig((config) => {
    configEvent = true
    state.config = config
    fixSelection()
  })
  api.onRuntime((commandId, info) => {
    state.runtime[commandId] = info
  })
  let mcpEvent = false
  api.onMcpStatus((status) => {
    mcpEvent = true
    state.mcp = status
  })
  const [config, runtime, info, mcp] = await Promise.all([api.getConfig(), api.getRuntime(), api.appInfo(), api.mcpStatus()])
  if (!configEvent) state.config = config
  if (!mcpEvent) state.mcp = mcp
  // Status events that arrived while loading are newer than the snapshot.
  state.runtime = { ...runtime, ...state.runtime }
  state.platform = info.platform
  state.osBuild = info.osBuild
  selectProject(findProject(saved.projectId)?.id ?? state.config.projects[0]?.id ?? null)
  state.ready = true
}
