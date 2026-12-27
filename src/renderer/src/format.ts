import type { Project, RunInfo } from '../../shared/types'

export function clock(ms: number | null): string {
  return ms ? new Date(ms).toLocaleTimeString(undefined, { hour12: false }) : ''
}

export function describeRun(info: RunInfo, now: number): string {
  switch (info.status) {
    case 'running':
      return `Running${info.pid === null ? '' : ` · PID ${info.pid}`} · started ${clock(info.startedAt)}`
    case 'stopping':
      return 'Stopping…'
    case 'stopped':
      return info.endedAt ? `Stopped · ${clock(info.endedAt)}` : 'Not running'
    case 'exited':
      return withRestart(`Finished · ${clock(info.endedAt)}`, info, now)
    case 'crashed':
      return withRestart(
        info.exitCode === null
          ? `Couldn't start · ${clock(info.endedAt)}`
          : `Exited with code ${info.exitCode} · ${clock(info.endedAt)}`,
        info,
        now
      )
  }
}

function withRestart(text: string, info: RunInfo, now: number): string {
  if (info.restartAt === null) return text
  const seconds = Math.max(0, Math.ceil((info.restartAt - now) / 1000))
  return `${text} · restarting in ${seconds}s`
}

/** Short label shown next to a command in the list, if any. */
export function runBadge(info: RunInfo): string {
  if (info.restartAt !== null) return 'restarting'
  if (info.status === 'stopping') return 'stopping'
  if (info.status === 'crashed') return info.exitCode === null ? 'failed' : `exit ${info.exitCode}`
  if (info.status === 'exited') return 'done'
  return ''
}

export function isWindows(platform: string): boolean {
  return platform === 'win32'
}

/** The folder a command runs in, for display. */
export function commandFolder(project: Project, workingDir: string, platform: string): string {
  if (!workingDir) return project.path
  const win = isWindows(platform)
  if (win ? /^[a-zA-Z]:[\\/]|^[\\/]{2}/.test(workingDir) : workingDir.startsWith('/')) return workingDir
  const sep = win ? '\\' : '/'
  const relative = workingDir.replace(/^\.[\\/]/, '').replace(/[\\/]/g, sep)
  return relative === '.' ? project.path : `${project.path.replace(/[\\/]+$/, '')}${sep}${relative}`
}

/** A folder picked in the dialog, relative to the project when it is inside it. */
export function relativeFolder(projectPath: string, folder: string, platform: string): string {
  const win = isWindows(platform)
  const trim = (p: string): string => p.replace(/[\\/]+$/, '')
  const base = trim(projectPath)
  const target = trim(folder)
  const same = (a: string, b: string): boolean => (win ? a.toLowerCase() === b.toLowerCase() : a === b)
  if (same(base, target)) return ''
  const prefix = base + (win ? '\\' : '/')
  const starts = win ? target.toLowerCase().startsWith(prefix.toLowerCase()) : target.startsWith(prefix)
  return starts ? target.slice(prefix.length) : target
}

export function baseName(folder: string): string {
  return folder.split(/[\\/]/).filter(Boolean).pop() ?? folder
}
