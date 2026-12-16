// App lifecycle: one window, one store, one process manager.
import fs from 'node:fs'
import path from 'node:path'
import { app, BrowserWindow, dialog, Menu, shell, type MenuItemConstructorOptions } from 'electron'
import { OutputForwarder, registerIpc } from './ipc'
import { McpService } from './mcp'
import { ProcessManager } from './processes'
import { SettingsFile } from './settings'
import { Store } from './store'
import { AppTray } from './tray'

// Lets tests (or a second setup) use a separate data folder.
if (process.env.COMMANDER_USER_DATA) app.setPath('userData', process.env.COMMANDER_USER_DATA)
// The same id as the installed app's shortcuts (appId in electron-builder.yml), so Windows shows notices as Commander's.
if (process.platform === 'win32' && app.isPackaged) app.setAppUserModelId('local.commander.app')

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  run()
}

function run(): void {
  let win: BrowserWindow | null = null
  let tray: AppTray | null = null
  /** Set once Commander really quits, so closing the window no longer hides it. */
  let quitting = false

  const send = (channel: string, ...args: unknown[]): void => {
    if (win && !win.isDestroyed()) win.webContents.send(channel, ...args)
  }

  app.on('window-all-closed', () => app.quit())

  void app.whenReady().then(() => {
    const store = new Store(app.getPath('userData'))
    const settings = new SettingsFile(app.getPath('userData'))
    const forwarder: OutputForwarder = new OutputForwarder(send, {
      outputEnd: (commandId) => procs.outputEnd(commandId),
      snapshot: (commandId) => procs.snapshot(commandId)
    })
    const procs: ProcessManager = new ProcessManager(
      (commandId) => store.findCommand(commandId),
      {
        runtime: (commandId, info) => {
          send('runtime', commandId, info)
          tray?.setRunning(procs.activeCount())
        },
        output: (event) => forwarder.push(event),
        cleared: (commandId, end) => send('output-cleared', commandId, end)
      },
      app.getAppPath()
    )
    store.onChange((config) => send('config', config))
    const mcp = new McpService(app.getPath('userData'), store, procs, app.getVersion())
    mcp.onStatus((status) => send('mcp-status', status))
    registerIpc(store, procs, forwarder, mcp)
    Menu.setApplicationMenu(buildMenu())
    void mcp.start()

    win = createWindow()

    const showWindow = (): void => {
      if (!win || win.isDestroyed()) return
      if (win.isMinimized()) win.restore()
      win.show()
      win.focus()
    }
    if (process.platform === 'win32') tray = new AppTray({ settings, open: showWindow, quit: () => app.quit() })

    // Nobody sees the terminal while the window is in the tray or minimized.
    const updateForwarding = (): void => {
      if (!win || win.isDestroyed()) return
      if (win.isVisible() && !win.isMinimized()) forwarder.resume()
      else forwarder.pause()
    }
    win.on('hide', updateForwarding)
    win.on('minimize', updateForwarding)
    win.on('show', updateForwarding)
    win.on('restore', updateForwarding)
    win.on('maximize', updateForwarding)

    // Quitting (the tray menu, the Quit menu item, or closing the window when it doesn't go to the tray)
    // asks first while commands are running.
    const confirmQuit = (): boolean => {
      const running = procs.activeCount()
      if (running === 0 || process.env.COMMANDER_NO_CONFIRM === '1') return true
      const options = {
        type: 'question' as const,
        buttons: ['Stop and quit', 'Cancel'],
        defaultId: 0,
        cancelId: 1,
        noLink: true,
        title: 'Commander',
        message: `${running} command${running === 1 ? ' is' : 's are'} still running.`,
        detail: 'Quitting stops them.'
      }
      // A hidden window can't hold a dialog, so then it stands alone.
      const parent = win && !win.isDestroyed() && win.isVisible() ? win : null
      const choice = parent ? dialog.showMessageBoxSync(parent, options) : dialog.showMessageBoxSync(options)
      return choice === 0
    }
    const stopEverythingAndQuit = (): void => {
      quitting = true
      void procs.stopAll().finally(() => app.quit())
    }

    win.on('close', (event) => {
      if (quitting) return
      if (tray && settings.get().closeToTray) {
        // Keep everything running and wait in the tray.
        event.preventDefault()
        win?.hide()
        tray.noticeOnce()
        return
      }
      if (procs.activeCount() === 0) return
      event.preventDefault()
      if (confirmQuit()) stopEverythingAndQuit()
    })
    // Windows is shutting down or signing out: let the window go.
    win.on('session-end', () => (quitting = true))

    app.on('before-quit', (event) => {
      if (quitting) return
      if (procs.activeCount() === 0) {
        quitting = true
        return
      }
      event.preventDefault()
      if (confirmQuit()) stopEverythingAndQuit()
    })

    // Opening Commander again (Start menu, desktop shortcut) brings the running one back, from the tray too.
    app.on('second-instance', showWindow)
  })
}

function createWindow(): BrowserWindow {
  // The installed app takes its icon from Commander.exe; when run from source, use the PNG.
  const devIcon = path.join(app.getAppPath(), 'build', 'icon.png')
  const win = new BrowserWindow({
    width: 1400,
    height: 880,
    minWidth: 960,
    minHeight: 520,
    title: 'Commander',
    icon: !app.isPackaged && fs.existsSync(devIcon) ? devIcon : undefined,
    backgroundColor: '#0e1013',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  })
  // The menu stays usable through its shortcuts (DevTools, zoom) without taking space.
  win.setMenuBarVisibility(false)
  win.once('ready-to-show', () => win.show())
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  // Dropping a file on the window would otherwise navigate away from the app.
  win.webContents.on('will-navigate', (event) => event.preventDefault())

  if (process.env.ELECTRON_RENDERER_URL) void win.loadURL(process.env.ELECTRON_RENDERER_URL)
  else void win.loadFile(path.join(__dirname, '../renderer/index.html'))
  return win
}

function buildMenu(): Menu {
  const view: MenuItemConstructorOptions = {
    label: 'View',
    submenu: [
      { role: 'forceReload' },
      { role: 'toggleDevTools' },
      { type: 'separator' },
      { role: 'resetZoom' },
      { role: 'zoomIn' },
      { role: 'zoomOut' }
    ]
  }
  if (process.platform === 'darwin') {
    // macOS (never tested): text fields need the Edit menu for Cmd+C / Cmd+V. Its shortcuts use Cmd,
    // so Ctrl+C should still reach the terminal.
    return Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, view, { role: 'windowMenu' }])
  }
  // Windows: no Edit menu, because its Ctrl+C / Ctrl+A shortcuts would be taken from the terminal.
  return Menu.buildFromTemplate([{ label: 'File', submenu: [{ role: 'quit' }] }, view])
}
