// The only bridge between the UI and Node: a small, typed API on window.api.
import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import type { CommanderApi } from '../shared/types'

const invoke = <T>(channel: string, ...args: unknown[]): Promise<T> => ipcRenderer.invoke(channel, ...args)

function listen<A extends unknown[]>(channel: string, cb: (...args: A) => void): () => void {
  const listener = (_event: IpcRendererEvent, ...args: unknown[]): void => cb(...(args as A))
  ipcRenderer.on(channel, listener)
  return () => {
    ipcRenderer.removeListener(channel, listener)
  }
}

const api: CommanderApi = {
  appInfo: () => invoke('app:info'),
  getConfig: () => invoke('config:get'),
  getRuntime: () => invoke('runtime:get'),
  pickFolder: (defaultPath) => invoke('dialog:pickFolder', defaultPath),
  showMenu: (items) => invoke('menu:show', items),
  clipboardRead: () => invoke('clipboard:read'),
  clipboardWrite: (text) => invoke('clipboard:write', text),
  openExternal: (url) => invoke('shell:openExternal', url),

  createProject: (input) => invoke('project:create', input),
  updateProject: (projectId, input) => invoke('project:update', projectId, input),
  deleteProject: (projectId) => invoke('project:delete', projectId),
  reorderProjects: (projectIds) => invoke('project:reorder', projectIds),

  createGroup: (projectId, name) => invoke('group:create', projectId, name),
  renameGroup: (projectId, groupId, name) => invoke('group:rename', projectId, groupId, name),
  setGroupCollapsed: (projectId, groupId, collapsed) => invoke('group:collapse', projectId, groupId, collapsed),
  deleteGroup: (projectId, groupId) => invoke('group:delete', projectId, groupId),
  setLayout: (projectId, layout) => invoke('layout:set', projectId, layout),

  createCommand: (projectId, groupId, input) => invoke('command:create', projectId, groupId, input),
  updateCommand: (projectId, commandId, input) => invoke('command:update', projectId, commandId, input),
  moveCommand: (projectId, commandId, groupId) => invoke('command:move', projectId, commandId, groupId),
  deleteCommand: (projectId, commandId) => invoke('command:delete', projectId, commandId),

  start: (commandId) => invoke('run:start', commandId),
  stop: (commandId) => invoke('run:stop', commandId),
  restart: (commandId) => invoke('run:restart', commandId),
  startGroup: (projectId, groupId) => invoke('run:startGroup', projectId, groupId),
  stopGroup: (projectId, groupId) => invoke('run:stopGroup', projectId, groupId),
  restartGroup: (projectId, groupId) => invoke('run:restartGroup', projectId, groupId),
  startProject: (projectId) => invoke('run:startProject', projectId),
  stopProject: (projectId) => invoke('run:stopProject', projectId),

  attach: (commandId) => invoke('pty:attach', commandId),
  write: (commandId, data) => ipcRenderer.send('pty:write', commandId, data),
  resize: (cols, rows) => ipcRenderer.send('pty:resize', cols, rows),
  clearOutput: (commandId) => invoke('pty:clear', commandId),

  mcpStatus: () => invoke('mcp:status'),
  setMcpEnabled: (enabled) => invoke('mcp:setEnabled', enabled),
  agents: () => invoke('agents:list'),
  addToAgent: (id) => invoke('agents:add', id),
  removeFromAgent: (id) => invoke('agents:remove', id),

  onConfig: (cb) => listen('config', cb),
  onRuntime: (cb) => listen('runtime', cb),
  onOutput: (cb) => listen('output', cb),
  onOutputCleared: (cb) => listen('output-cleared', cb),
  onMcpStatus: (cb) => listen('mcp-status', cb)
}

contextBridge.exposeInMainWorld('api', api)
