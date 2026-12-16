// App preferences, in settings.json in the app's data folder. Projects live in commander.json, agent access in mcp.json.
import fs from 'node:fs'
import path from 'node:path'

export interface AppSettings {
  /** The window's close button hides Commander to the system tray instead of quitting. */
  closeToTray: boolean
  /** The notice saying where Commander went has been shown once. */
  trayNoticeShown: boolean
}

const DEFAULTS: AppSettings = { closeToTray: true, trayNoticeShown: false }

export class SettingsFile {
  readonly file: string
  private value: AppSettings

  constructor(dir: string) {
    this.file = path.join(dir, 'settings.json')
    this.value = { ...DEFAULTS, ...load(this.file) }
  }

  get(): Readonly<AppSettings> {
    return this.value
  }

  update(patch: Partial<AppSettings>): void {
    this.value = { ...this.value, ...patch }
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true })
      fs.writeFileSync(this.file, `${JSON.stringify(this.value, null, 2)}\n`, 'utf8')
    } catch (err) {
      console.error(`Could not save ${this.file}:`, err)
    }
  }
}

/** Known settings with a usable value; anything else falls back to the default. */
function load(file: string): Partial<AppSettings> {
  try {
    const raw: unknown = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (!raw || typeof raw !== 'object') return {}
    const known = Object.keys(DEFAULTS) as (keyof AppSettings)[]
    return Object.fromEntries(
      known.filter((key) => typeof (raw as Record<string, unknown>)[key] === 'boolean').map((key) => [key, (raw as AppSettings)[key]])
    )
  } catch {
    return {}
  }
}
