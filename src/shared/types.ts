// Types shared by the main process, the preload bridge and the UI.

export interface CommandDef {
  id: string
  name: string
  command: string
  /** Relative to the project folder (or absolute). Empty means the project folder itself. */
  workingDir: string
  env: Record<string, string>
  /** Started by the project's Start button. */
  autoStart: boolean
  /** Started again automatically whenever it exits on its own. */
  autoRestart: boolean
}

export interface Group {
  id: string
  name: string
  collapsed: boolean
  commands: CommandDef[]
}

export interface Project {
  id: string
  name: string
  path: string
  /** Commands that are not in any group. */
  commands: CommandDef[]
  groups: Group[]
}

export interface AppConfig {
  version: 1
  projects: Project[]
}

/** Pseudo group id for a project's ungrouped commands in group actions. */
export const UNGROUPED = '__ungrouped__'

export type RunStatus = 'stopped' | 'running' | 'stopping' | 'exited' | 'crashed'

export interface RunInfo {
  status: RunStatus
  /** null while not running, and for a moment after a start. */
  pid: number | null
  exitCode: number | null
  startedAt: number | null
  endedAt: number | null
  /** When an automatic restart is scheduled (epoch ms), otherwise null. */
  restartAt: number | null
}

export interface ProjectInput {
  name: string
  path: string
}

export type CommandInput = Omit<CommandDef, 'id'>

/** Full ordering of a project's commands, sent after a drag and drop. */
export interface Layout {
  commands: string[]
  groups: { id: string; commandIds: string[] }[]
}

export interface OutputSnapshot {
  data: string
  /** Total number of characters ever written for this command. */
  end: number
}

export interface OutputEvent {
  id: string
  data: string
  end: number
}

export interface AppInfo {
  platform: string
  /** Windows build number, 0 elsewhere. */
  osBuild: number
}

/** The MCP server that lets AI agents see and run commands. */
export interface McpStatus {
  /** Whether agents may connect. Saved in mcp.json. */
  enabled: boolean
  state: 'off' | 'starting' | 'listening' | 'error'
  /** e.g. http://127.0.0.1:7340/mcp */
  url: string
  port: number
  /** Agents send it as "Authorization: Bearer <token>". */
  token: string
  /** Why the server isn't running, when state is 'error'. */
  error: string | null
  /** Where the port, token and on/off setting are saved. */
  settingsFile: string
}

/** AI agents whose MCP settings Commander can add itself to. */
export type AgentId = 'claude' | 'codex' | 'antigravity'

export interface AgentStatus {
  id: AgentId
  name: string
  /** The agent's own settings file that lists its MCP servers. */
  file: string
  /** not-found: the agent isn't on this computer. outdated: added with another address or token. */
  state: 'not-found' | 'not-added' | 'added' | 'outdated' | 'error'
  /** Why the file can't be read or changed, when state is 'error'. */
  error: string | null
  /** What makes the agent load a change, e.g. "Restart Codex to use it." */
  reloadHint: string
}

export interface MenuItemSpec {
  id?: string
  label?: string
  enabled?: boolean
  separator?: boolean
  submenu?: MenuItemSpec[]
}

export interface CommanderApi {
  appInfo(): Promise<AppInfo>
  getConfig(): Promise<AppConfig>
  getRuntime(): Promise<Record<string, RunInfo>>
  pickFolder(defaultPath?: string): Promise<string | null>
  showMenu(items: MenuItemSpec[]): Promise<string | null>
  clipboardRead(): Promise<string>
  clipboardWrite(text: string): Promise<void>
  openExternal(url: string): Promise<void>

  createProject(input: ProjectInput): Promise<string>
  updateProject(projectId: string, input: ProjectInput): Promise<void>
  deleteProject(projectId: string): Promise<void>
  reorderProjects(projectIds: string[]): Promise<void>

  createGroup(projectId: string, name: string): Promise<string>
  renameGroup(projectId: string, groupId: string, name: string): Promise<void>
  setGroupCollapsed(projectId: string, groupId: string, collapsed: boolean): Promise<void>
  deleteGroup(projectId: string, groupId: string): Promise<void>
  setLayout(projectId: string, layout: Layout): Promise<void>

  createCommand(projectId: string, groupId: string | null, input: CommandInput): Promise<string>
  updateCommand(projectId: string, commandId: string, input: CommandInput): Promise<void>
  moveCommand(projectId: string, commandId: string, groupId: string | null): Promise<void>
  deleteCommand(projectId: string, commandId: string): Promise<void>

  start(commandId: string): Promise<void>
  stop(commandId: string): Promise<void>
  restart(commandId: string): Promise<void>
  startGroup(projectId: string, groupId: string): Promise<void>
  stopGroup(projectId: string, groupId: string): Promise<void>
  restartGroup(projectId: string, groupId: string): Promise<void>
  startProject(projectId: string): Promise<void>
  stopProject(projectId: string): Promise<void>

  /** Start showing a command's output: returns what it has printed so far. */
  attach(commandId: string | null): Promise<OutputSnapshot>
  write(commandId: string, data: string): void
  resize(cols: number, rows: number): void
  clearOutput(commandId: string): Promise<void>

  mcpStatus(): Promise<McpStatus>
  setMcpEnabled(enabled: boolean): Promise<McpStatus>
  agents(): Promise<AgentStatus[]>
  addToAgent(id: AgentId): Promise<AgentStatus[]>
  removeFromAgent(id: AgentId): Promise<AgentStatus[]>

  onConfig(cb: (config: AppConfig) => void): () => void
  onRuntime(cb: (commandId: string, info: RunInfo) => void): () => void
  onOutput(cb: (event: OutputEvent) => void): () => void
  onOutputCleared(cb: (commandId: string, end: number) => void): () => void
  onMcpStatus(cb: (status: McpStatus) => void): () => void
}
