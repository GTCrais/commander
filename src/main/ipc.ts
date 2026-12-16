// Connects the UI (through the preload bridge) to the store and the process manager.
import os from 'node:os'
import {
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  Menu,
  shell,
  type IpcMainInvokeEvent,
  type MenuItemConstructorOptions
} from 'electron'
import type { AgentId, CommandInput, Layout, MenuItemSpec, OutputEvent, ProjectInput } from '../shared/types'
import { addToAgent, agentStatuses, removeFromAgent, type Connection } from './agents'
import type { McpService } from './mcp'
import type { ProcessManager } from './processes'
import type { Store } from './store'

type Send = (channel: string, ...args: unknown[]) => void

/**
 * Sends output to the UI for the one command it is showing, batched into small bursts.
 * Everything else stays in the process manager until the UI asks for it.
 */
export class OutputForwarder {
  private watched: string | null = null
  private pending: { data: string; end: number } | null = null
  private timer: NodeJS.Timeout | null = null
  /** While the window is hidden: where the watched command's output had got to when last sent. */
  private heldFrom: number | null = null

  constructor(
    private readonly send: Send,
    private readonly source: Pick<ProcessManager, 'outputEnd' | 'snapshot'>
  ) {}

  watch(commandId: string | null): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    this.pending = null
    this.watched = commandId
    // The UI gets everything up to now in its snapshot.
    if (this.heldFrom !== null) this.heldFrom = commandId ? this.source.outputEnd(commandId) : 0
  }

  /**
   * The window is hidden or minimized: hold output back. Browsers slow hidden pages down, so busy
   * output would pile up in the UI; the process manager keeps it anyway.
   */
  pause(): void {
    if (this.heldFrom !== null) return
    this.flush()
    this.heldFrom = this.watched ? this.source.outputEnd(this.watched) : 0
  }

  /** The window is back: send what was printed meanwhile, then carry on live. */
  resume(): void {
    const from = this.heldFrom
    this.heldFrom = null
    if (from === null || !this.watched) return
    const id = this.watched
    const { data, end } = this.source.snapshot(id)
    const missed = end - from
    if (missed <= 0) return
    // Output that's no longer all kept (cleared, or very long) replaces what the terminal shows.
    if (missed > data.length) this.send('output-cleared', id, end - data.length)
    if (data) this.send('output', { id, data: missed > data.length ? data : data.slice(data.length - missed), end })
  }

  push(event: OutputEvent): void {
    if (event.id !== this.watched || this.heldFrom !== null) return
    if (this.pending) {
      this.pending.data += event.data
      this.pending.end = event.end
    } else {
      this.pending = { data: event.data, end: event.end }
    }
    if (!this.timer) this.timer = setTimeout(() => this.flush(), 8)
  }

  private flush(): void {
    this.timer = null
    if (this.pending && this.watched) this.send('output', { id: this.watched, ...this.pending })
    this.pending = null
  }
}

export function registerIpc(store: Store, procs: ProcessManager, forwarder: OutputForwarder, mcp: McpService): void {
  const handle = <A extends unknown[]>(channel: string, fn: (...args: A) => unknown): void => {
    ipcMain.handle(channel, (_event: IpcMainInvokeEvent, ...args: unknown[]) => fn(...(args as A)))
  }
  const stopAll = async (ids: string[]): Promise<void> => {
    await Promise.all(ids.map((id) => procs.stop(id)))
  }

  // ---- app

  handle('app:info', () => ({
    platform: process.platform,
    osBuild: process.platform === 'win32' ? Number(os.release().split('.')[2]) || 0 : 0
  }))
  handle('config:get', () => store.config)
  handle('runtime:get', () => procs.allInfo())
  handle('clipboard:read', () => clipboard.readText())
  handle('clipboard:write', (text: string) => clipboard.writeText(String(text)))
  handle('shell:openExternal', async (url: string) => {
    if (typeof url === 'string' && /^https?:\/\//i.test(url)) await shell.openExternal(url)
  })

  ipcMain.handle('dialog:pickFolder', async (event, defaultPath?: string) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    const options = {
      properties: ['openDirectory' as const],
      defaultPath: typeof defaultPath === 'string' && defaultPath ? defaultPath : undefined
    }
    const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
    return result.canceled ? null : (result.filePaths[0] ?? null)
  })

  ipcMain.handle('menu:show', (event, items: MenuItemSpec[]) => {
    return new Promise<string | null>((resolve) => {
      let done = false
      const finish = (value: string | null): void => {
        if (!done) {
          done = true
          resolve(value)
        }
      }
      const toTemplate = (list: MenuItemSpec[]): MenuItemConstructorOptions[] =>
        list.map((item): MenuItemConstructorOptions => {
          if (item.separator) return { type: 'separator' }
          // A single & marks a keyboard shortcut letter on Windows; show names like "Build & test" as typed.
          const label = (item.label ?? '').replace(/&/g, '&&')
          const option: MenuItemConstructorOptions = { label, enabled: item.enabled !== false }
          if (item.submenu) option.submenu = toTemplate(item.submenu)
          else option.click = () => finish(item.id ?? null)
          return option
        })
      const win = BrowserWindow.fromWebContents(event.sender) ?? undefined
      Menu.buildFromTemplate(toTemplate(Array.isArray(items) ? items : [])).popup({
        window: win,
        // The close callback can arrive before the click: give the click a moment to win.
        callback: () => setTimeout(() => finish(null), 100)
      })
    })
  })

  // ---- projects

  handle('project:create', (input: ProjectInput) => store.createProject(input))
  handle('project:update', (projectId: string, input: ProjectInput) => store.updateProject(projectId, input))
  handle('project:delete', async (projectId: string) => {
    const ids = store.allCommands(store.project(projectId)).map((c) => c.id)
    await stopAll(ids)
    store.deleteProject(projectId)
    for (const id of ids) procs.forget(id)
  })
  handle('project:reorder', (projectIds: string[]) => store.reorderProjects(projectIds))

  // ---- groups

  handle('group:create', (projectId: string, name: string) => store.createGroup(projectId, name))
  handle('group:rename', (projectId: string, groupId: string, name: string) => store.renameGroup(projectId, groupId, name))
  handle('group:collapse', (projectId: string, groupId: string, collapsed: boolean) =>
    store.setGroupCollapsed(projectId, groupId, collapsed)
  )
  handle('group:delete', (projectId: string, groupId: string) => store.deleteGroup(projectId, groupId))
  handle('layout:set', (projectId: string, layout: Layout) => store.setLayout(projectId, layout))

  // ---- commands

  handle('command:create', (projectId: string, groupId: string | null, input: CommandInput) =>
    store.createCommand(projectId, groupId, input)
  )
  handle('command:update', (projectId: string, commandId: string, input: CommandInput) =>
    store.updateCommand(projectId, commandId, input)
  )
  handle('command:move', (projectId: string, commandId: string, groupId: string | null) =>
    store.moveCommand(projectId, commandId, groupId)
  )
  handle('command:delete', async (projectId: string, commandId: string) => {
    if (!store.findCommand(commandId)) return
    await procs.stop(commandId)
    store.deleteCommand(projectId, commandId)
    procs.forget(commandId)
  })

  // ---- running

  handle('run:start', (commandId: string) => procs.start(commandId))
  handle('run:stop', (commandId: string) => procs.stop(commandId))
  handle('run:restart', (commandId: string) => procs.restart(commandId))

  handle('run:startGroup', (projectId: string, groupId: string) => {
    for (const command of store.commandsInGroup(projectId, groupId)) procs.start(command.id)
  })
  handle('run:stopGroup', (projectId: string, groupId: string) =>
    stopAll(store.commandsInGroup(projectId, groupId).map((c) => c.id))
  )
  handle('run:restartGroup', async (projectId: string, groupId: string) => {
    const targets = store.commandsInGroup(projectId, groupId).filter((c) => procs.isRestartable(c.id))
    await Promise.all(targets.map((c) => procs.restart(c.id)))
  })

  handle('run:startProject', (projectId: string) => {
    for (const command of store.allCommands(store.project(projectId))) {
      if (command.autoStart) procs.start(command.id)
    }
  })
  handle('run:stopProject', (projectId: string) => stopAll(store.allCommands(store.project(projectId)).map((c) => c.id)))

  // ---- terminal

  handle('pty:attach', (commandId: string | null) => {
    forwarder.watch(commandId)
    return commandId ? procs.snapshot(commandId) : { data: '', end: 0 }
  })
  handle('pty:clear', (commandId: string) => procs.clearOutput(commandId))
  ipcMain.on('pty:write', (_event, commandId: string, data: string) => procs.write(commandId, data))
  ipcMain.on('pty:resize', (_event, cols: number, rows: number) => procs.resize(cols, rows))

  // ---- agents (MCP)

  handle('mcp:status', () => mcp.status())
  handle('mcp:setEnabled', (enabled: boolean) => mcp.setEnabled(enabled === true))

  // Adding Commander to the agents' own settings files, with the current address and token.
  const connection = (): Connection => {
    const { url, token } = mcp.status()
    return { url, token }
  }
  handle('agents:list', () => agentStatuses(connection()))
  handle('agents:add', (id: AgentId) => addToAgent(id, connection()))
  handle('agents:remove', (id: AgentId) => removeFromAgent(id, connection()))
}
