// Runs commands in pseudo-terminals, keeps their output, and handles stop, restart and auto-restart.
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import * as pty from 'node-pty'
import type { CommandDef, OutputEvent, OutputSnapshot, Project, RunInfo, RunStatus } from '../shared/types'

/** Output kept per command (characters). Older output is dropped first. */
const MAX_OUTPUT_CHARS = 2_000_000
/** How long a stopped command gets to exit after Ctrl+C before its process tree is killed. */
const STOP_GRACE_MS = 3000
const QUIT_GRACE_MS = 1500
/** A run that lasts this long resets the auto-restart backoff. */
const STABLE_RUN_MS = 30_000
const MAX_RESTART_DELAY_MS = 30_000
/** Windows exit code after Ctrl+C (STATUS_CONTROL_C_EXIT), as signed and unsigned. */
const CTRL_C_EXIT_CODES = new Set([3221225786, -1073741510])
/** cmd.exe asks this after Ctrl+C while a .cmd/.bat file (npm.cmd, pnpm.cmd, ...) is running. */
const BATCH_PROMPT = /Terminate batch job \(Y\/N\)\?\s*$/
export const ANSI = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]/g
/** Variables from how Commander itself was launched, which shouldn't leak into commands. */
const OWN_ENV = /^(npm_|ELECTRON_|NODE_ENV_ELECTRON_VITE$|INIT_CWD$)/i

export interface ResolvedCommand {
  project: Project
  command: CommandDef
}

export interface ProcessEvents {
  runtime(commandId: string, info: RunInfo): void
  output(event: OutputEvent): void
  cleared(commandId: string, end: number): void
}

interface Output {
  chunks: string[]
  size: number
  /** Total characters ever appended; lets the UI line up a snapshot with live events. */
  end: number
  /** Last visible character, to know whether a notice needs a line break first. */
  lastChar: string
}

interface Run {
  commandId: string
  pty: pty.IPty
  /** null until the process has started, see learnPid. */
  pid: number | null
  stopRequested: boolean
  answeredBatchPrompt: boolean
  tail: string
  killTimer: NodeJS.Timeout | null
  exited: Promise<void>
  markExited: () => void
}

interface Entry {
  info: RunInfo
  output: Output
  run: Run | null
  restartTimer: NodeJS.Timeout | null
  /** Consecutive runs that ended within STABLE_RUN_MS, for auto-restart backoff. */
  quickExits: number
}

const IDLE: RunInfo = { status: 'stopped', pid: null, exitCode: null, startedAt: null, endedAt: null, restartAt: null }

export class ProcessManager {
  private readonly entries = new Map<string, Entry>()
  private cols = 120
  private rows = 30

  constructor(
    private readonly resolve: (commandId: string) => ResolvedCommand | null,
    private readonly events: ProcessEvents,
    /** Commander's own folder: PATH entries inside it are removed from commands' environment. */
    private readonly appRoot: string
  ) {}

  // ---- state

  info(commandId: string): RunInfo {
    return this.entries.get(commandId)?.info ?? IDLE
  }

  allInfo(): Record<string, RunInfo> {
    const result: Record<string, RunInfo> = {}
    for (const [id, entry] of this.entries) result[id] = entry.info
    return result
  }

  isActive(commandId: string): boolean {
    return Boolean(this.entries.get(commandId)?.run)
  }

  /** What a group restart acts on: running, crashed, or waiting to restart. Not what the user stopped. */
  isRestartable(commandId: string): boolean {
    const entry = this.entries.get(commandId)
    if (!entry) return false
    return entry.run !== null || entry.info.status === 'crashed' || entry.info.restartAt !== null
  }

  activeCount(): number {
    let count = 0
    for (const entry of this.entries.values()) if (entry.run) count++
    return count
  }

  // ---- control

  start(commandId: string): void {
    const resolved = this.resolve(commandId)
    if (!resolved) return
    const entry = this.entry(commandId)
    if (entry.run) return
    this.cancelRestart(entry)

    const { project, command } = resolved
    const cwd = path.resolve(project.path, command.workingDir || '.')
    if (!isDirectory(cwd)) {
      this.notice(commandId, `Folder not found: ${cwd}`, 'error')
      this.fail(commandId, entry)
      return
    }

    let proc: pty.IPty
    try {
      const [file, args] = shellInvocation(command.command)
      proc = pty.spawn(file, args, {
        name: 'xterm-256color',
        cols: this.cols,
        rows: this.rows,
        cwd,
        env: buildEnv(command.env, this.appRoot)
      })
    } catch (err) {
      this.notice(commandId, `Could not start: ${(err as Error).message}`, 'error')
      this.fail(commandId, entry)
      return
    }

    let markExited: () => void = () => {}
    const exited = new Promise<void>((resolve) => (markExited = resolve))
    const run: Run = {
      commandId,
      pty: proc,
      pid: proc.pid || null,
      stopRequested: false,
      answeredBatchPrompt: false,
      tail: '',
      killTimer: null,
      exited,
      markExited
    }
    entry.run = run
    this.setInfo(commandId, entry, {
      status: 'running',
      pid: run.pid,
      exitCode: null,
      startedAt: Date.now(),
      endedAt: null,
      restartAt: null
    })
    proc.onData((data) => this.handleData(run, data))
    proc.onExit(({ exitCode, signal }) => this.handleExit(run, exitCode, signal))
  }

  /** Sends Ctrl+C, then kills the whole process tree if it hasn't exited after the grace period. */
  stop(commandId: string, graceMs = STOP_GRACE_MS): Promise<void> {
    const entry = this.entries.get(commandId)
    if (!entry) return Promise.resolve()
    if (entry.restartTimer) {
      this.cancelRestart(entry)
      this.setInfo(commandId, entry, { ...entry.info, restartAt: null })
    }
    const run = entry.run
    if (!run) return Promise.resolve()
    if (!run.stopRequested) {
      run.stopRequested = true
      this.setInfo(commandId, entry, { ...entry.info, status: 'stopping' })
      try {
        run.pty.write('\x03')
      } catch {
        // The process is already gone; onExit will follow.
      }
      run.killTimer = setTimeout(() => this.forceKill(run), graceMs)
    } else if (run.killTimer && graceMs < STOP_GRACE_MS) {
      clearTimeout(run.killTimer)
      run.killTimer = setTimeout(() => this.forceKill(run), graceMs)
    }
    return run.exited
  }

  async restart(commandId: string): Promise<void> {
    await this.stop(commandId)
    this.start(commandId)
  }

  /** Stops everything, faster than a normal stop. Used when quitting. */
  async stopAll(graceMs = QUIT_GRACE_MS): Promise<void> {
    await Promise.all([...this.entries.keys()].map((id) => this.stop(id, graceMs)))
  }

  /** Drops what's kept for a deleted command. Stop it first. */
  forget(commandId: string): void {
    const entry = this.entries.get(commandId)
    if (!entry || entry.run) return
    this.cancelRestart(entry)
    this.entries.delete(commandId)
  }

  // ---- terminal

  write(commandId: string, data: string): void {
    const run = this.entries.get(commandId)?.run
    if (!run || typeof data !== 'string') return
    try {
      run.pty.write(data)
    } catch {
      // Ignore input for a process that is exiting.
    }
  }

  /** All commands share the size of the terminal pane, so switching between them never resizes. */
  resize(cols: number, rows: number): void {
    if (!Number.isInteger(cols) || !Number.isInteger(rows) || cols < 10 || rows < 2) return
    if (cols === this.cols && rows === this.rows) return
    this.cols = cols
    this.rows = rows
    for (const entry of this.entries.values()) {
      try {
        entry.run?.pty.resize(cols, rows)
      } catch {
        // The process may have just exited.
      }
    }
  }

  snapshot(commandId: string): OutputSnapshot {
    const output = this.entries.get(commandId)?.output
    if (!output) return { data: '', end: 0 }
    const data = output.chunks.join('')
    output.chunks = data ? [data] : []
    return { data, end: output.end }
  }

  /** Position after the last character a command has written, to read only what comes later. */
  outputEnd(commandId: string): number {
    return this.entries.get(commandId)?.output.end ?? 0
  }

  /** The last `maxChars` characters of a command's output, escape codes included. */
  recentOutput(commandId: string, maxChars: number): string {
    const chunks = this.entries.get(commandId)?.output.chunks ?? []
    const parts: string[] = []
    let length = 0
    for (let i = chunks.length - 1; i >= 0 && length < maxChars; i--) {
      parts.push(chunks[i])
      length += chunks[i].length
    }
    const text = parts.reverse().join('')
    return text.length > maxChars ? text.slice(text.length - maxChars) : text
  }

  clearOutput(commandId: string): void {
    const entry = this.entries.get(commandId)
    if (!entry) return
    entry.output.chunks = []
    entry.output.size = 0
    entry.output.lastChar = '\n'
    this.events.cleared(commandId, entry.output.end)
  }

  // ---- internals

  private entry(commandId: string): Entry {
    let entry = this.entries.get(commandId)
    if (!entry) {
      entry = {
        info: IDLE,
        output: { chunks: [], size: 0, end: 0, lastChar: '\n' },
        run: null,
        restartTimer: null,
        quickExits: 0
      }
      this.entries.set(commandId, entry)
    }
    return entry
  }

  private setInfo(commandId: string, entry: Entry, info: RunInfo): void {
    entry.info = info
    this.events.runtime(commandId, info)
  }

  private fail(commandId: string, entry: Entry): void {
    this.setInfo(commandId, entry, {
      status: 'crashed',
      pid: null,
      exitCode: null,
      startedAt: null,
      endedAt: Date.now(),
      restartAt: null
    })
  }

  private cancelRestart(entry: Entry): void {
    if (entry.restartTimer) clearTimeout(entry.restartTimer)
    entry.restartTimer = null
  }

  /**
   * On Windows, node-pty starts the process a moment after spawn() returns: until then its pid is 0.
   * It is known by the time the first output arrives, which every Windows terminal sends at once.
   */
  private learnPid(run: Run): void {
    if (run.pid !== null || !run.pty.pid) return
    run.pid = run.pty.pid
    const entry = this.entries.get(run.commandId)
    if (entry?.run === run) this.setInfo(run.commandId, entry, { ...entry.info, pid: run.pid })
  }

  private handleData(run: Run, data: string): void {
    this.learnPid(run)
    this.append(run.commandId, data)
    if (run.stopRequested && !run.answeredBatchPrompt && process.platform === 'win32') {
      run.tail = (run.tail + data.replace(ANSI, '')).slice(-200)
      if (BATCH_PROMPT.test(run.tail)) {
        run.answeredBatchPrompt = true
        try {
          run.pty.write('Y\r')
        } catch {
          // Already exiting.
        }
      }
    }
  }

  private handleExit(run: Run, exitCode: number, signal?: number): void {
    if (run.killTimer) clearTimeout(run.killTimer)
    run.killTimer = null
    run.markExited()
    const entry = this.entries.get(run.commandId)
    if (!entry || entry.run !== run) return
    entry.run = null
    const now = Date.now()
    const time = clock(now)

    // Stopped from Commander, or with Ctrl+C typed into the terminal (130 is a shell's exit code after Ctrl+C).
    const interrupted =
      CTRL_C_EXIT_CODES.has(exitCode) || signal === 2 || (process.platform !== 'win32' && exitCode === 130)
    if (run.stopRequested || interrupted) {
      entry.quickExits = 0
      this.notice(run.commandId, `■ Stopped · ${time}`, 'dim')
      this.setInfo(run.commandId, entry, { ...entry.info, status: 'stopped', pid: null, exitCode, endedAt: now, restartAt: null })
      return
    }

    // Windows could not start the process: node-pty reports that as an exit, with Windows' error number.
    if (run.pid === null && !run.pty.pid) {
      this.notice(run.commandId, `Could not start${exitCode > 0 ? `: Windows error ${exitCode}` : ''}`, 'error')
      this.fail(run.commandId, entry)
      return
    }

    const crashed = exitCode !== 0
    const status: RunStatus = crashed ? 'crashed' : 'exited'
    this.notice(run.commandId, crashed ? `✖ Exited with code ${exitCode} · ${time}` : `✔ Finished · ${time}`, crashed ? 'error' : 'dim')

    let restartAt: number | null = null
    if (this.resolve(run.commandId)?.command.autoRestart) {
      const ranFor = now - (entry.info.startedAt ?? now)
      entry.quickExits = ranFor >= STABLE_RUN_MS ? 0 : entry.quickExits + 1
      // 1s, 1s, 2s, 4s ... up to 30s while it keeps exiting quickly.
      const delay = Math.min(MAX_RESTART_DELAY_MS, 1000 * 2 ** Math.max(0, entry.quickExits - 1))
      restartAt = now + delay
      this.notice(run.commandId, `Restarting in ${Math.round(delay / 1000)}s…`, 'dim')
      entry.restartTimer = setTimeout(() => {
        entry.restartTimer = null
        this.start(run.commandId)
      }, delay)
    }
    this.setInfo(run.commandId, entry, { ...entry.info, status, pid: null, exitCode, endedAt: now, restartAt })
  }

  private forceKill(run: Run): void {
    run.killTimer = null
    this.learnPid(run)
    // Without a pid nothing has started yet, and closing the terminal is enough.
    void (run.pid === null ? Promise.resolve() : killTree(run.pid)).finally(() => {
      try {
        run.pty.kill()
      } catch {
        // Already gone.
      }
      // If the pty never reports the exit, finish the run ourselves.
      setTimeout(() => {
        if (this.entries.get(run.commandId)?.run === run) this.handleExit(run, -1)
      }, 2000)
    })
  }

  private append(commandId: string, data: string): void {
    const output = this.entry(commandId).output
    output.chunks.push(data)
    output.size += data.length
    output.end += data.length
    const visible = data.replace(ANSI, '')
    if (visible) output.lastChar = visible[visible.length - 1]
    if (output.size > MAX_OUTPUT_CHARS) trimOutput(output)
    this.events.output({ id: commandId, data, end: output.end })
  }

  /** A grey (or red) status line in the command's output. */
  private notice(commandId: string, text: string, tone: 'dim' | 'error'): void {
    const output = this.entry(commandId).output
    const lead = output.lastChar === '\n' ? '' : '\r\n'
    const color = tone === 'error' ? '\x1b[31m' : '\x1b[90m'
    this.append(commandId, `\x1b[0m${lead}${color}${text}\x1b[0m\r\n`)
  }
}

function trimOutput(output: Output): void {
  let excess = output.size - MAX_OUTPUT_CHARS
  while (excess > 0 && output.chunks.length > 0) {
    const first = output.chunks[0]
    if (first.length <= excess) {
      output.chunks.shift()
      output.size -= first.length
      excess -= first.length
    } else {
      // Cut at a line break so the kept output starts on a clean line.
      const lineBreak = first.indexOf('\n', excess)
      const cut = lineBreak === -1 ? excess : lineBreak + 1
      output.chunks[0] = first.slice(cut)
      output.size -= cut
      excess = 0
    }
  }
}

function shellInvocation(command: string): [string, string | string[]] {
  if (process.platform === 'win32') {
    // Same as Node's `shell: true`: /s keeps the command line exactly as typed.
    return [process.env.ComSpec || 'cmd.exe', `/d /s /c "${command}"`]
  }
  if (process.platform === 'darwin') {
    // macOS (never tested): apps opened from the Dock get a bare PATH. An interactive login shell reads
    // ~/.zprofile and ~/.zshrc, so Homebrew, nvm, fnm and Herd should be found just like in Terminal.
    return [process.env.SHELL || '/bin/zsh', ['-ilc', command]]
  }
  return [process.env.SHELL || '/bin/sh', ['-lc', command]]
}

function buildEnv(extra: Record<string, string>, appRoot: string): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && !OWN_ENV.test(key)) env[key] = value
  }
  // `npm run dev` puts Commander's own node_modules/.bin folders on PATH; take them off again.
  const root = path.resolve(appRoot).toLowerCase()
  const binSuffix = `${path.sep}node_modules${path.sep}.bin`
  const isOwnPathEntry = (entry: string): boolean => {
    if (!entry) return false
    const lower = path.resolve(entry).toLowerCase()
    if (lower === root || lower.startsWith(root + path.sep)) return true
    if (lower.includes(`${path.sep}@npmcli${path.sep}run-script`)) return true
    if (!lower.endsWith(binSuffix)) return false
    const owner = lower.slice(0, -binSuffix.length)
    return root === owner || root.startsWith(owner.endsWith(path.sep) ? owner : owner + path.sep)
  }
  for (const key of Object.keys(env)) {
    if (key.toLowerCase() !== 'path') continue
    env[key] = env[key]
      .split(path.delimiter)
      .filter((entry) => !isOwnPathEntry(entry))
      .join(path.delimiter)
  }
  for (const [key, value] of Object.entries(extra)) {
    if (process.platform === 'win32') {
      // Windows variable names are case-insensitive: replace, don't duplicate.
      for (const existing of Object.keys(env)) if (existing.toLowerCase() === key.toLowerCase()) delete env[existing]
    }
    env[key] = value
  }
  return env
}

function killTree(pid: number): Promise<void> {
  return new Promise((resolve) => {
    if (process.platform === 'win32') {
      execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, () => resolve())
      return
    }
    // An interactive shell runs its command in a separate process group, so killing the shell's
    // group isn't enough: list every process, find all descendants of the shell, and kill them.
    execFile('ps', ['-A', '-o', 'pid=,ppid='], (err, stdout) => {
      const tree = [pid]
      if (!err) {
        const children = new Map<number, number[]>()
        for (const line of stdout.split('\n')) {
          const [child, parent] = line.trim().split(/\s+/).map(Number)
          if (!child || Number.isNaN(parent)) continue
          const siblings = children.get(parent)
          if (siblings) siblings.push(child)
          else children.set(parent, [child])
        }
        for (let i = 0; i < tree.length; i++) tree.push(...(children.get(tree[i]) ?? []))
      }
      for (const target of tree) {
        try {
          process.kill(target, 'SIGKILL')
        } catch {
          // Already gone.
        }
      }
      try {
        process.kill(-pid, 'SIGKILL')
      } catch {
        // No such process group.
      }
      resolve()
    })
  })
}

function isDirectory(folder: string): boolean {
  try {
    return fs.statSync(folder).isDirectory()
  } catch {
    return false
  }
}

function clock(ms: number): string {
  return new Date(ms).toLocaleTimeString(undefined, { hour12: false })
}
