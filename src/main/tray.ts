// The system tray icon: keeps Commander one click away while its window is hidden.
import path from 'node:path'
import { app, Menu, Tray } from 'electron'
import type { SettingsFile } from './settings'

interface TrayOptions {
  settings: SettingsFile
  open(): void
  quit(): void
}

export class AppTray {
  private readonly tray: Tray
  private running = 0

  constructor(private readonly options: TrayOptions) {
    this.tray = new Tray(iconPath())
    this.tray.on('click', () => options.open())
    this.refresh()
  }

  /** Shows how many commands are running, in the tooltip and the menu. */
  setRunning(count: number): void {
    if (count === this.running) return
    this.running = count
    this.refresh()
  }

  /** Says where Commander went, the first time its window is hidden. */
  noticeOnce(): void {
    if (this.options.settings.get().trayNoticeShown) return
    this.options.settings.update({ trayNoticeShown: true })
    this.tray.displayBalloon({
      icon: iconPath(),
      title: 'Commander is still running',
      content: "It's in the system tray, next to the clock, and your commands keep running. Right-click the icon to quit."
    })
  }

  private refresh(): void {
    const { settings, open, quit } = this.options
    const running = this.running === 0 ? 'No commands running' : `${this.running} command${this.running === 1 ? '' : 's'} running`
    this.tray.setToolTip(this.running === 0 ? 'Commander' : `Commander · ${running}`)
    this.tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: running, enabled: false },
        { type: 'separator' },
        { label: 'Open Commander', click: () => open() },
        {
          label: 'Keep running when the window is closed',
          type: 'checkbox',
          checked: settings.get().closeToTray,
          click: (item) => settings.update({ closeToTray: item.checked })
        },
        { type: 'separator' },
        { label: 'Quit Commander', click: () => quit() }
      ])
    )
  }
}

/** build/tray.ico: electron-builder copies it next to the app archive, because Windows can't load an icon from inside it. */
function iconPath(): string {
  return app.isPackaged ? path.join(process.resourcesPath, 'tray.ico') : path.join(app.getAppPath(), 'build', 'tray.ico')
}
