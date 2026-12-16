// Adds Commander's MCP server to the AI agents on this computer (Claude Code, Codex, Antigravity) by
// editing each agent's own settings file. Only Commander's entry changes: every edit is parsed back
// and compared with the original before the file is replaced, and anything else in it stays as it was.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { parse as parseToml } from 'smol-toml'
import type { AgentId, AgentStatus } from '../shared/types'

/** The name Commander's server gets in each agent's settings. */
const SERVER = 'commander'
const ATTEMPTS = 5

export interface Connection {
  url: string
  token: string
}

interface Agent {
  id: AgentId
  name: string
  reloadHint: string
  file: string
  installed: boolean
  /** Commander's entry in the file, or undefined. Throws when the file can't be parsed. */
  entry(text: string): unknown
  isCurrent(entry: unknown, connection: Connection): boolean
  /** The file's settings without Commander's entry, to check that an edit changed nothing else. */
  rest(text: string): unknown
  /** The file's text with Commander's entry set to `connection`, or taken out when it's null. */
  update(text: string, connection: Connection | null): string
}

export function agentStatuses(connection: Connection): AgentStatus[] {
  return agents().map((agent): AgentStatus => {
    const base = { id: agent.id, name: agent.name, file: agent.file, reloadHint: agent.reloadHint, error: null }
    if (!agent.installed) return { ...base, state: 'not-found' }
    try {
      const entry = agent.entry(withoutBom(readText(agent.file)))
      return { ...base, state: entry === undefined ? 'not-added' : agent.isCurrent(entry, connection) ? 'added' : 'outdated' }
    } catch (err) {
      return { ...base, state: 'error', error: `Can't read ${agent.file}: ${(err as Error).message}` }
    }
  })
}

export async function addToAgent(id: AgentId, connection: Connection): Promise<AgentStatus[]> {
  await change(id, connection)
  return agentStatuses(connection)
}

export async function removeFromAgent(id: AgentId, connection: Connection): Promise<AgentStatus[]> {
  await change(id, null)
  return agentStatuses(connection)
}

/** Sets or removes Commander's entry. Reads, edits and writes in one go, and starts over if the agent wrote the file meanwhile. */
async function change(id: AgentId, target: Connection | null): Promise<void> {
  const agent = agents().find((a) => a.id === id)
  if (!agent) throw new Error('Unknown agent.')
  if (!agent.installed) throw new Error(`${agent.name} isn't on this computer.`)
  for (let attempt = 1; ; attempt++) {
    const raw = readText(agent.file)
    const bom = raw.startsWith('﻿') ? '﻿' : ''
    const before = raw.slice(bom.length)
    let after: string
    try {
      after = agent.update(before, target)
      check(agent, before, after, target)
    } catch (err) {
      throw new Error(`Commander left ${agent.file} as it was: ${(err as Error).message}. Add Commander there by hand instead.`)
    }
    if (after === before) return
    try {
      replaceFile(agent.file, bom + after)
    } catch (err) {
      if (attempt < ATTEMPTS && isBusy(err)) {
        await sleep(100 * attempt)
        continue
      }
      throw new Error(`Couldn't save ${agent.file}: ${(err as Error).message}`)
    }
    // Read it back: the agent may have saved the file at the same moment.
    if (readText(agent.file) === bom + after) return
    if (attempt >= ATTEMPTS) throw new Error(`${agent.name} kept changing ${agent.file}. Try again in a moment.`)
  }
}

/** Throws unless the edit did exactly what was asked and nothing else. */
function check(agent: Agent, before: string, after: string, target: Connection | null): void {
  const entry = agent.entry(after)
  if (target ? !agent.isCurrent(entry, target) : entry !== undefined) throw new Error("the edit didn't come out right")
  if (canonical(agent.rest(before)) !== canonical(agent.rest(after))) throw new Error('the edit would have changed other settings')
}

// ---- the agents

function agents(): Agent[] {
  // COMMANDER_AGENT_HOME points tests at a fake home folder.
  const testHome = process.env.COMMANDER_AGENT_HOME
  const home = testHome || os.homedir()
  const codexHome = (!testHome && process.env.CODEX_HOME) || path.join(home, '.codex')
  const gemini = path.join(home, '.gemini')
  const bearer = (c: Connection): string => `Bearer ${c.token}`
  return [
    jsonAgent({
      id: 'claude',
      name: 'Claude Code',
      reloadHint: 'Start a new Claude Code session to use it.',
      // User scope: every project, in the CLI and in the Claude desktop app's Code sessions.
      file: path.join(home, '.claude.json'),
      installed: fs.existsSync(path.join(home, '.claude.json')) || fs.existsSync(path.join(home, '.claude')),
      entry: (c) => ({ type: 'http', url: c.url, headers: { Authorization: bearer(c) } }),
      isCurrent: (e, c) => e.url === c.url && authorization(e.headers) === bearer(c)
    }),
    {
      id: 'codex',
      name: 'Codex',
      reloadHint: 'Restart Codex to use it.',
      // Shared by the Codex app, CLI and IDE extension.
      file: path.join(codexHome, 'config.toml'),
      installed: fs.existsSync(codexHome),
      entry: (text) => {
        const servers = parseToml(text).mcp_servers
        return isObject(servers) ? servers[SERVER] : undefined
      },
      isCurrent: (e, c) => isObject(e) && e.url === c.url && authorization(e.http_headers) === bearer(c),
      rest: (text) => withoutEntry(parseToml(text), 'mcp_servers'),
      update: (text, c) => updateToml(text, c)
    },
    jsonAgent({
      id: 'antigravity',
      name: 'Antigravity',
      reloadHint: 'Restart Antigravity to use it.',
      // The global file of Antigravity's app, IDE and CLI.
      file: path.join(gemini, 'config', 'mcp_config.json'),
      installed: fs.existsSync(path.join(gemini, 'antigravity')) || fs.existsSync(path.join(gemini, 'config', 'mcp_config.json')),
      entry: (c) => ({ serverUrl: c.url, headers: { Authorization: bearer(c) } }),
      isCurrent: (e, c) => (e.serverUrl ?? e.url) === c.url && authorization(e.headers) === bearer(c)
    })
  ]
}

interface JsonAgentSpec {
  id: AgentId
  name: string
  reloadHint: string
  file: string
  installed: boolean
  entry(connection: Connection): Record<string, unknown>
  isCurrent(entry: Record<string, unknown>, connection: Connection): boolean
}

/** An agent that keeps its MCP servers under "mcpServers" in a JSON file. */
function jsonAgent(spec: JsonAgentSpec): Agent {
  const read = (text: string): Record<string, unknown> => {
    if (!text.trim()) return {}
    const value: unknown = JSON.parse(text)
    if (!isObject(value)) throw new Error("it doesn't hold a JSON object")
    if (value.mcpServers !== undefined && !isObject(value.mcpServers)) throw new Error('its "mcpServers" is not an object')
    return value
  }
  return {
    id: spec.id,
    name: spec.name,
    reloadHint: spec.reloadHint,
    file: spec.file,
    installed: spec.installed,
    entry: (text) => {
      const servers = read(text).mcpServers
      return isObject(servers) ? servers[SERVER] : undefined
    },
    isCurrent: (entry, connection) => isObject(entry) && spec.isCurrent(entry, connection),
    rest: (text) => withoutEntry(read(text), 'mcpServers'),
    update: (text, connection) => {
      const config = read(text)
      const servers = isObject(config.mcpServers) ? config.mcpServers : {}
      if (connection) servers[SERVER] = spec.entry(connection)
      else delete servers[SERVER]
      config.mcpServers = servers
      const eol = text.includes('\r\n') ? '\r\n' : '\n'
      const json = JSON.stringify(config, null, 2).replace(/\n/g, eol)
      return !text.trim() || /\n$/.test(text) ? json + eol : json
    }
  }
}

// ---- TOML (Codex): edited as text, so comments and layout stay as they are

/** One part of a dotted TOML key: bare, "basic" or 'literal'. */
const KEY_PART = String.raw`(?:[A-Za-z0-9_-]+|"(?:[^"\\\r\n]|\\.)*"|'[^'\r\n]*')`
const TABLE_HEADER = new RegExp(String.raw`^\s*\[\[?\s*(${KEY_PART}(?:\s*\.\s*${KEY_PART})*)\s*\]\]?\s*(?:#.*)?$`)
const KEY_PARTS = new RegExp(KEY_PART, 'g')

/** The key parts of a [table] or [[array]] header line, or null for any other line. */
function tableName(line: string): string[] | null {
  const match = TABLE_HEADER.exec(line)
  if (!match) return null
  return (match[1].match(KEY_PARTS) ?? []).map((part) => {
    if (part.startsWith("'")) return part.slice(1, -1)
    if (part.startsWith('"')) {
      try {
        return JSON.parse(part) as string
      } catch {
        return part.slice(1, -1)
      }
    }
    return part
  })
}

function updateToml(text: string, connection: Connection | null): string {
  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  const body = text.replace(/\r?\n$/, '')
  const lines = body === '' ? [] : body.split(/\r?\n/)
  const isServer = (name: string[] | null): boolean => name?.[0] === 'mcp_servers'
  const isOurs = (name: string[] | null): boolean => isServer(name) && name?.[1] === SERVER

  // Take out Commander's tables. Comments right above the next table belong to that table: keep them.
  const kept: string[] = []
  let skipped: string[] | null = null
  const keepTrailingComments = (): void => {
    if (!skipped) return
    let start = skipped.length
    while (start > 0 && skipped[start - 1].trim().startsWith('#')) start--
    kept.push(...skipped.slice(start))
  }
  for (const line of lines) {
    const name = tableName(line)
    if (name) {
      keepTrailingComments()
      skipped = isOurs(name) ? [] : null
    }
    if (skipped) skipped.push(line)
    else kept.push(line)
  }
  keepTrailingComments()

  if (connection) {
    const block = [
      `[mcp_servers.${SERVER}]`,
      `url = ${JSON.stringify(connection.url)}`,
      `http_headers = { "Authorization" = ${JSON.stringify(`Bearer ${connection.token}`)} }`
    ]
    // Right after the other MCP servers, or at the end.
    let after = -1
    let table: string[] | null = null
    kept.forEach((line, i) => {
      table = tableName(line) ?? table
      const content = line.trim() !== '' && !line.trim().startsWith('#')
      if (content && isServer(table)) after = i
    })
    if (after >= 0) {
      kept.splice(after + 1, 0, '', ...block)
    } else {
      while (kept.length > 0 && kept[kept.length - 1].trim() === '') kept.pop()
      kept.push(...(kept.length > 0 ? [''] : []), ...block)
    }
  }
  return kept.length > 0 ? kept.join(eol) + eol : ''
}

// ---- helpers

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function authorization(headers: unknown): unknown {
  if (!isObject(headers)) return undefined
  const key = Object.keys(headers).find((k) => k.toLowerCase() === 'authorization')
  return key === undefined ? undefined : headers[key]
}

/** A copy of the settings without Commander's server, and without the server list if that leaves it empty. */
function withoutEntry(config: Record<string, unknown>, listKey: string): Record<string, unknown> {
  const copy = { ...config }
  const servers = copy[listKey]
  if (isObject(servers)) {
    const others = { ...servers }
    delete others[SERVER]
    if (Object.keys(others).length > 0) copy[listKey] = others
    else delete copy[listKey]
  }
  return copy
}

/** JSON with object keys sorted, to compare settings regardless of order. */
function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) =>
    isObject(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : v
  )
}

function readText(file: string): string {
  try {
    return fs.readFileSync(file, 'utf8')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return ''
    throw err
  }
}

function withoutBom(text: string): string {
  return text.startsWith('﻿') ? text.slice(1) : text
}

/** Writes a temporary file next to it, then swaps it in, so the agent never reads a half-written file. */
function replaceFile(file: string, text: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  let mode = 0o600
  try {
    mode = fs.statSync(file).mode & 0o777
  } catch {
    // A new file: only the user may read it, since it holds the token.
  }
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.commander-${process.pid}.tmp`)
  fs.writeFileSync(tmp, text, { encoding: 'utf8', mode })
  try {
    fs.renameSync(tmp, file)
  } catch (err) {
    fs.rmSync(tmp, { force: true })
    throw err
  }
}

function isBusy(err: unknown): boolean {
  const code = (err as NodeJS.ErrnoException).code
  return code === 'EPERM' || code === 'EBUSY' || code === 'EACCES'
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}
