// Lets AI agents use Commander through MCP (Model Context Protocol): a Streamable HTTP endpoint on
// 127.0.0.1 that answers only local MCP clients holding the token saved in mcp.json.
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import type { McpStatus } from '../shared/types'
import type { ProcessManager } from './processes'
import type { Store } from './store'
import { INSTRUCTIONS, registerTools } from './tools'

export const DEFAULT_MCP_PORT = 7340
const HOST = '127.0.0.1'
const ENDPOINT = '/mcp'

interface Settings {
  enabled: boolean
  port: number
  token: string
}

type Listener = (status: McpStatus) => void

export class McpService {
  readonly file: string
  private settings: Settings
  /** COMMANDER_MCP_PORT, for tests or a second setup: used instead of the saved port, never saved. 0 picks a free port. */
  private readonly portOverride: number | null
  private server: http.Server | null = null
  private state: McpStatus['state'] = 'off'
  private error: string | null = null
  private boundPort = 0
  private readonly listeners = new Set<Listener>()

  constructor(
    dir: string,
    private readonly store: Store,
    private readonly procs: ProcessManager,
    private readonly version: string
  ) {
    this.file = path.join(dir, 'mcp.json')
    this.settings = loadSettings(this.file)
    this.portOverride = parsePort(process.env.COMMANDER_MCP_PORT)
  }

  onStatus(listener: Listener): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  status(): McpStatus {
    const port = this.state === 'listening' ? this.boundPort : (this.portOverride ?? this.settings.port)
    return {
      enabled: this.settings.enabled,
      state: this.state,
      url: `http://${HOST}:${port}${ENDPOINT}`,
      port,
      token: this.settings.token,
      error: this.error,
      settingsFile: this.file
    }
  }

  async start(): Promise<void> {
    if (!this.settings.enabled || this.server) return
    const port = this.portOverride ?? this.settings.port
    const server = http.createServer((req, res) => {
      this.handle(req, res).catch((err: unknown) => {
        console.error('MCP request failed:', err)
        if (!res.headersSent) reply(res, 500, 'Commander could not handle the request.')
        else res.end()
      })
    })
    this.server = server
    this.setState('starting', null)
    try {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject)
        server.listen(port, HOST, () => {
          server.off('error', reject)
          resolve()
        })
      })
    } catch (err) {
      if (this.server === server) this.server = null
      this.setState('error', listenError(err as NodeJS.ErrnoException, port, this.file))
      return
    }
    if (this.server !== server) return // Turned off while starting.
    server.on('error', (err) => console.error('MCP server error:', err))
    this.boundPort = (server.address() as AddressInfo).port
    this.setState('listening', null)
  }

  async stop(): Promise<void> {
    const server = this.server
    this.server = null
    if (server) {
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
    this.setState('off', null)
  }

  /** Turns the server on or off and saves the choice. Turning it on re-reads mcp.json, so a changed port applies. */
  async setEnabled(enabled: boolean): Promise<McpStatus> {
    if (enabled) {
      await this.stop()
      this.settings = loadSettings(this.file)
    }
    if (this.settings.enabled !== enabled) {
      this.settings = { ...this.settings, enabled }
      saveSettings(this.file, this.settings)
    }
    if (enabled) await this.start()
    else await this.stop()
    return this.status()
  }

  private setState(state: McpStatus['state'], error: string | null): void {
    this.state = state
    this.error = error
    const status = this.status()
    for (const listener of this.listeners) listener(status)
  }

  private async handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if ((req.url ?? '').split('?')[0] !== ENDPOINT) return reply(res, 404, `Not found. The MCP endpoint is ${ENDPOINT}.`)
    // Web pages can't use the endpoint: browsers send an Origin header, and DNS rebinding changes the Host.
    if (req.headers.origin !== undefined) return reply(res, 403, 'Requests from web pages are not allowed.')
    if (!this.isLocalHost(req.headers.host)) return reply(res, 403, 'Unexpected Host header.')
    if (!this.isAuthorized(req.headers.authorization)) {
      return reply(res, 401, 'Missing or wrong token. In Commander, click "Agents" at the bottom left to copy the setup.')
    }
    // Stateless: every request stands alone, there are no sessions and no server-sent event streams.
    if (req.method !== 'POST') return reply(res, 405, 'Use POST.', { Allow: 'POST' })

    const server = new McpServer({ name: 'commander', version: this.version }, { instructions: INSTRUCTIONS })
    registerTools(server, this.store, this.procs)
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
    res.on('close', () => {
      void transport.close()
      void server.close()
    })
    await server.connect(transport)
    await transport.handleRequest(req, res)
  }

  private isLocalHost(host: string | undefined): boolean {
    const value = (host ?? '').toLowerCase()
    return value === `${HOST}:${this.boundPort}` || value === `localhost:${this.boundPort}`
  }

  private isAuthorized(header: string | undefined): boolean {
    const match = /^Bearer\s+(\S+)\s*$/i.exec(header ?? '')
    if (!match) return false
    const given = Buffer.from(match[1])
    const expected = Buffer.from(this.settings.token)
    return given.length === expected.length && timingSafeEqual(given, expected)
  }
}

function reply(res: http.ServerResponse, status: number, message: string, headers: Record<string, string> = {}): void {
  res.writeHead(status, { 'Content-Type': 'application/json', ...headers })
  res.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32000, message }, id: null }))
}

function listenError(err: NodeJS.ErrnoException, port: number, file: string): string {
  const fix = `Change "port" in ${file} and try again.`
  if (err.code === 'EADDRINUSE') return `Port ${port} is already in use by another program. ${fix}`
  if (err.code === 'EACCES') return `Port ${port} can't be used; the system may have reserved it. ${fix}`
  return `Could not start on port ${port}: ${err.message}`
}

function parsePort(value: string | undefined): number | null {
  if (value === undefined || value.trim() === '') return null
  const port = Number(value)
  return Number.isInteger(port) && port >= 0 && port <= 65535 ? port : null
}

function newToken(): string {
  return randomBytes(24).toString('base64url')
}

/** Reads mcp.json, filling in what's missing (a new token the first time) and saving the result. */
function loadSettings(file: string): Settings {
  let raw: Record<string, unknown> | null = null
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) raw = parsed as Record<string, unknown>
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      // Keep a copy of a file that can't be read before replacing it.
      try {
        fs.copyFileSync(file, `${file}.unreadable-${Date.now()}`)
      } catch {
        // Nothing to keep.
      }
    }
  }
  const port = Number(raw?.port)
  const token = raw?.token
  const settings: Settings = {
    enabled: raw?.enabled !== false,
    port: Number.isInteger(port) && port >= 1 && port <= 65535 ? port : DEFAULT_MCP_PORT,
    token: typeof token === 'string' && /^[\x21-\x7e]{16,}$/.test(token) ? token : newToken()
  }
  if (!raw || raw.enabled !== settings.enabled || raw.port !== settings.port || raw.token !== settings.token) {
    saveSettings(file, settings)
  }
  return settings
}

function saveSettings(file: string, settings: Settings): void {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, `${JSON.stringify(settings, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 })
  } catch (err) {
    console.error(`Could not save ${file}:`, err)
  }
}
