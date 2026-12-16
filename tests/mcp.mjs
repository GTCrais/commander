// End-to-end check of the MCP server that lets AI agents use Commander: launches the built app with a
// temporary data folder, connects like an agent would, and uses every tool.
// Run with `npm run test:mcp` (builds first). Never touches your real data folder.
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import { _electron as electron } from 'playwright-core'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { parse as parseToml } from 'smol-toml'

const require = createRequire(import.meta.url)
const electronPath = require('electron')
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const shots = path.join(root, 'test-results')
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-mcp-'))
const dataDir = path.join(work, 'data')
const shopDir = path.join(work, 'shop')
const blogDir = path.join(work, 'blog')

fs.mkdirSync(shots, { recursive: true })
fs.mkdirSync(dataDir, { recursive: true })
fs.mkdirSync(path.join(shopDir, 'app', 'Jobs'), { recursive: true })
fs.mkdirSync(blogDir, { recursive: true })

const worker = `const name = process.argv[2] || 'worker'
console.log('\\x1b[32m' + name + ' started\\x1b[0m pid ' + process.pid + ' FOO=' + (process.env.FOO || ''))
let n = 0
setInterval(() => console.log(name + ' tick ' + ++n), 200)
`
fs.writeFileSync(path.join(shopDir, 'worker.js'), worker)
fs.writeFileSync(path.join(blogDir, 'worker.js'), worker)
fs.writeFileSync(path.join(shopDir, 'crash.js'), `console.log('about to fail'); console.error('Error: boom'); process.exit(3)\n`)

// A fake home folder with the agents' own settings files, to test adding Commander to them.
const agentHome = path.join(work, 'home')
const claudeFile = path.join(agentHome, '.claude.json')
const codexFile = path.join(agentHome, '.codex', 'config.toml')
const antigravityFile = path.join(agentHome, '.gemini', 'config', 'mcp_config.json')
fs.mkdirSync(path.join(agentHome, '.claude'), { recursive: true })
fs.mkdirSync(path.dirname(codexFile), { recursive: true })
fs.mkdirSync(path.dirname(antigravityFile), { recursive: true })
fs.mkdirSync(path.join(agentHome, '.gemini', 'antigravity'), { recursive: true })
const claudeOriginal = JSON.stringify(
  { numStartups: 7, mcpServers: { solo: { type: 'stdio', command: 'C:\\Solo\\mcp.exe', args: [], env: {} } }, projects: { 'C:/work': { allowedTools: [] } } },
  null,
  2
)
fs.writeFileSync(claudeFile, claudeOriginal)
const codexOriginal = [
  '# Codex settings',
  'model = "gpt-5"',
  '',
  '[desktop]',
  'theme = "dark"',
  '',
  '[plugins."browser@openai-bundled"]',
  'enabled = true',
  '',
  '[mcp_servers.node_repl]',
  'command = "node"',
  'startup_timeout_sec = 30',
  '',
  '[mcp_servers.node_repl.env]',
  'NODE_PATH = "C:\\\\node"',
  '',
  '# A remote server',
  '[mcp_servers.robinhood-trading]',
  'url = "https://example.com/mcp"',
  '',
  '[mcp_servers.aws-mcp]',
  'command = "uvx"',
  'args = [',
  '  "aws-mcp",',
  '  "--readonly",',
  ']',
  '',
  "[projects.'c:\\users\\me\\desktop']",
  'trust_level = "trusted"',
  ''
].join('\n')
fs.writeFileSync(codexFile, codexOriginal)
fs.writeFileSync(antigravityFile, '')

// Two projects that both have a "Queue workers" group with a command named "queue", so bare names are ambiguous.
const command = (id, name, line, extra = {}) => ({ id, name, command: line, workingDir: '', env: {}, autoStart: true, autoRestart: false, ...extra })
fs.writeFileSync(
  path.join(dataDir, 'commander.json'),
  JSON.stringify({
    version: 1,
    projects: [
      {
        id: 'p-shop',
        name: 'Shop',
        path: shopDir,
        commands: [command('c-once', 'once', 'node -e "console.log(42)"', { autoStart: false })],
        groups: [
          { id: 'g-workers', name: 'Queue workers', collapsed: false, commands: [command('c-queue', 'queue', 'node worker.js shop-queue', { env: { FOO: 'bar' } })] }
        ]
      },
      {
        id: 'p-blog',
        name: 'Blog',
        path: blogDir,
        commands: [],
        groups: [{ id: 'g-blog-workers', name: 'Queue workers', collapsed: false, commands: [command('c-blog-queue', 'queue', 'node worker.js blog-queue')] }]
      }
    ]
  })
)

const results = []
let failed = false
const seenPids = new Set()

function check(label, ok, detail = '') {
  results.push(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `  (${detail})` : ''}`)
  console.log(results[results.length - 1])
  if (!ok) failed = true
}

async function waitFor(label, fn, timeout = 15000) {
  const start = Date.now()
  while (Date.now() - start < timeout) {
    const value = await fn()
    if (value) return value
    await new Promise((r) => setTimeout(r, 100))
  }
  throw new Error(`Timed out waiting for: ${label}`)
}

function alive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

/** A plain HTTP request, to check what the endpoint refuses. */
function rawRequest(port, { method = 'POST', urlPath = '/mcp', headers = {} } = {}) {
  const body = JSON.stringify({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'raw', version: '1' } }
  })
  return new Promise((resolve) => {
    const req = http.request(
      { host: '127.0.0.1', port, method, path: urlPath, headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...headers } },
      (res) => {
        let data = ''
        res.on('data', (chunk) => (data += chunk))
        res.on('end', () => resolve({ status: res.statusCode, body: data }))
      }
    )
    req.on('error', (err) => resolve({ status: 0, error: err.code }))
    req.end(method === 'POST' ? body : undefined)
  })
}

async function connect(status) {
  const client = new Client({ name: 'commander-test', version: '1.0.0' })
  const transport = new StreamableHTTPClientTransport(new URL(status.url), {
    requestInit: { headers: { Authorization: `Bearer ${status.token}` } }
  })
  await client.connect(transport)
  return client
}

let client
async function call(name, args = {}) {
  const result = await client.callTool({ name, arguments: args })
  const texts = result.content.filter((c) => c.type === 'text').map((c) => c.text)
  let data = null
  try {
    data = JSON.parse(texts[0])
  } catch {
    // Not JSON: an error message.
  }
  for (const item of [data, ...(Array.isArray(data?.commands) ? data.commands : [])]) {
    if (item?.pid) seenPids.add(item.pid)
  }
  return { error: result.isError === true, data, text: texts.join('\n'), output: texts[1] ?? '' }
}

// COMMANDER_EXE=path\to\Commander.exe tests a packaged build instead of the source build.
const packagedExe = process.env.COMMANDER_EXE
console.log(packagedExe ? `Testing packaged app: ${packagedExe}` : 'Testing source build (out/)')
const app = await electron.launch({
  executablePath: packagedExe || electronPath,
  args: packagedExe ? [] : ['.'],
  cwd: root,
  env: { ...process.env, COMMANDER_USER_DATA: dataDir, COMMANDER_NO_CONFIRM: '1', COMMANDER_MCP_PORT: '0', COMMANDER_AGENT_HOME: agentHome }
})

try {
  const page = await app.firstWindow()
  await page.setViewportSize({ width: 1400, height: 860 }).catch(() => {})
  await page.waitForSelector('.app')
  const mcpStatus = () => page.evaluate(() => window.api.mcpStatus())
  const runtime = () => page.evaluate(() => window.api.getRuntime())
  const config = () => page.evaluate(() => window.api.getConfig())

  // ---- the server starts with the app and saves its settings
  let status = await waitFor('MCP server listening', async () => {
    const s = await mcpStatus()
    return s.state === 'listening' ? s : null
  })
  check('server listens on 127.0.0.1', /^http:\/\/127\.0\.0\.1:\d+\/mcp$/.test(status.url), status.url)
  const saved = JSON.parse(fs.readFileSync(path.join(dataDir, 'mcp.json'), 'utf8'))
  check('mcp.json saved with a token, on, default port', saved.enabled === true && saved.port === 7340 && saved.token === status.token && saved.token.length >= 20)
  await page.waitForSelector('.agents-detail')
  check('sidebar shows the server', (await page.locator('.agents-detail').innerText()).includes(`MCP :${status.port}`))

  // ---- only local MCP clients with the token get in
  const port = status.port
  const auth = { Authorization: `Bearer ${status.token}` }
  check('no token: 401', (await rawRequest(port)).status === 401)
  check('wrong token: 401', (await rawRequest(port, { headers: { Authorization: 'Bearer nope-nope-nope-nope-nope' } })).status === 401)
  check('web page (Origin header): 403', (await rawRequest(port, { headers: { ...auth, Origin: 'http://evil.example' } })).status === 403)
  check('other Host name (DNS rebinding): 403', (await rawRequest(port, { headers: { ...auth, Host: `evil.example:${port}` } })).status === 403)
  check('GET: 405', (await rawRequest(port, { method: 'GET', headers: auth })).status === 405)
  check('other path: 404', (await rawRequest(port, { urlPath: '/', headers: auth })).status === 404)
  const ok = await rawRequest(port, { headers: { ...auth, Host: `localhost:${port}` } })
  check('token + localhost: 200', ok.status === 200 && ok.body.includes('"serverInfo"'), String(ok.status))

  // ---- connect like an agent
  client = await connect(status)
  const tools = (await client.listTools()).tools
  const names = tools.map((t) => t.name).sort()
  const expected = [
    'create_command',
    'get_command',
    'list_commands',
    'list_projects',
    'restart_command',
    'restart_group',
    'start_command',
    'start_group',
    'stop_command',
    'stop_group'
  ]
  check('all ten tools listed', JSON.stringify(names) === JSON.stringify(expected), names.join(', '))
  check('read-only tools are marked read-only', tools.filter((t) => t.annotations?.readOnlyHint).map((t) => t.name).sort().join() === 'get_command,list_commands,list_projects')
  check('server explains itself to agents', (client.getInstructions() ?? '').includes('list_commands'))

  // ---- seeing projects, groups and commands
  const projects = await call('list_projects')
  const shop = projects.data?.find((p) => p.name === 'Shop')
  check('list_projects: both projects', projects.data?.length === 2)
  check('list_projects: groups and counts', shop?.groups[0]?.name === 'Queue workers' && shop.groups[0].commands === 1 && shop.ungrouped_commands === 1 && shop.running === 0)

  const bySubfolder = await call('list_commands', { project: path.join(shopDir, 'app', 'Jobs') })
  check('list_commands: a folder inside the project finds it', bySubfolder.data?.length === 1 && bySubfolder.data[0].name === 'Shop', bySubfolder.text.slice(0, 120))
  const workers = bySubfolder.data?.[0]?.groups?.[0]
  check('list_commands: commands by group with status', workers?.name === 'Queue workers' && workers.commands[0]?.name === 'queue' && workers.commands[0]?.status === 'stopped')
  if (process.platform === 'win32') {
    const loose = await call('list_commands', { project: shopDir.toUpperCase().replace(/\\/g, '/') })
    check('list_commands: folder matching ignores case and slashes on Windows', loose.data?.[0]?.name === 'Shop')
  }
  const all = await call('list_commands')
  check('list_commands: all projects without a project', all.data?.length === 2)

  const ambiguous = await call('get_command', { command: 'queue' })
  check('ambiguous name is an error naming both', ambiguous.error && ambiguous.text.includes('Shop') && ambiguous.text.includes('Blog'), ambiguous.text)
  const queue = await call('get_command', { command: 'queue', project: 'shop' })
  check('get_command: settings and status', queue.data?.id === 'c-queue' && queue.data.status === 'stopped' && queue.data.env?.FOO === 'bar' && queue.data.group?.name === 'Queue workers' && queue.data.folder === shopDir)
  const byLine = await call('get_command', { command: 'node worker.js blog-queue' })
  check('get_command: by exact command line', byLine.data?.id === 'c-blog-queue')
  check('unknown command is an error', (await call('get_command', { command: 'nope' })).error)
  check('unknown project is an error', (await call('list_commands', { project: 'Nope' })).error)

  // ---- start, output, restart, stop
  const started = await call('start_command', { command: 'queue', project: 'Shop' })
  check('start_command: running with a pid', started.data?.status === 'running' && Number.isInteger(started.data.pid), started.text.slice(0, 160))
  check('start_command: returns its first output', started.output.includes('shop-queue tick') && started.output.includes('FOO=bar'), started.output.slice(0, 160))
  check('start_command: output is plain text', !/\x1b/.test(started.output))
  const rtStarted = (await runtime())['c-queue']
  check('the window sees the start', rtStarted?.status === 'running' && rtStarted.pid === started.data.pid)
  await waitFor('running count in the sidebar', async () => (await page.locator('.project-item', { hasText: 'Shop' }).locator('.project-count').innerText().catch(() => '')) === '1', 5000).catch(() => null)
  check('sidebar counts it as running', (await page.locator('.project-item', { hasText: 'Shop' }).locator('.project-count').innerText().catch(() => '')) === '1')

  const again = await call('start_command', { command: 'c-queue' })
  check('starting a running command does nothing', again.data?.pid === started.data.pid && /already running/.test(again.data?.note ?? ''))

  await new Promise((r) => setTimeout(r, 700))
  const withOutput = await call('get_command', { command: 'c-queue', output_lines: 5 })
  const lines = withOutput.output.split('\n').slice(1)
  check('get_command: last N output lines', lines.length === 5 && lines.every((l) => l.includes('shop-queue tick')), lines.join(' | '))
  check('get_command: uptime while running', typeof withOutput.data?.uptime === 'string')

  const oldPid = started.data.pid
  const restarted = await call('restart_command', { command: 'queue', project: shopDir })
  check('restart_command: new process', restarted.data?.status === 'running' && restarted.data.pid !== oldPid, `${oldPid} -> ${restarted.data?.pid}`)
  check('restart_command: old process is gone', !alive(oldPid))
  check('restart_command: output since the restart', restarted.output.includes('Stopped') && restarted.output.includes('shop-queue started'), restarted.output.slice(0, 200))

  const stopped = await call('stop_command', { command: 'queue', project: 'Shop' })
  check('stop_command: stopped', stopped.data?.status === 'stopped' && !stopped.data.pid)
  check('stop_command: process is gone', !alive(restarted.data.pid))
  const stoppedAgain = await call('stop_command', { command: 'queue', project: 'Shop' })
  check('stopping a stopped command says so', /not running/.test(stoppedAgain.data?.note ?? ''))

  // ---- create
  const created = await call('create_command', { project: 'Shop', name: 'mailer', command: 'node worker.js mailer', group: 'Mail', auto_restart: true })
  check('create_command: creates the group by name', created.data?.group?.name === 'Mail' && /Created the group/.test(created.data.note ?? ''), created.text.slice(0, 160))
  check('create_command: settings saved', created.data?.auto_restart === true && created.data.auto_start === true && created.data.status === 'stopped')
  const onDisk = JSON.parse(fs.readFileSync(path.join(dataDir, 'commander.json'), 'utf8')).projects[0]
  check('create_command: written to commander.json', onDisk.groups.some((g) => g.name === 'Mail' && g.commands.some((c) => c.name === 'mailer')))
  await page.locator('.cmd-row', { hasText: 'mailer' }).waitFor({ timeout: 5000 }).catch(() => null)
  check('the window shows the new command', await page.locator('.cmd-row', { hasText: 'mailer' }).isVisible())
  const intoExisting = await call('create_command', { project: 'Shop', name: 'second queue', command: 'node worker.js second', group: 'queue WORKERS' })
  const groupsNow = (await config()).projects[0].groups
  check('create_command: existing group matched by name', intoExisting.data?.group?.id === 'g-workers' && groupsNow.length === 2, groupsNow.map((g) => g.name).join(', '))
  const ungrouped = await call('create_command', { project: 'Shop', command: 'node crash.js', auto_start: false })
  check('create_command: no group, name defaults to the command', ungrouped.data?.group === null && ungrouped.data.name === 'node crash.js' && ungrouped.data.auto_start === false)
  check('create_command: duplicate name refused', (await call('create_command', { project: 'Shop', name: 'MAILER', command: 'x' })).error)
  const badFolder = await call('create_command', { project: 'Shop', name: 'lost', command: 'x', working_dir: 'missing' })
  check('create_command: missing folder refused', badFolder.error && badFolder.text.includes('Folder not found'))

  // ---- a command that fails at once is reported as crashed, with its output
  const crashed = await call('start_command', { command: 'node crash.js', project: 'Shop' })
  check('crash reported with exit code', crashed.data?.status === 'crashed' && crashed.data.exit_code === 3, crashed.text.slice(0, 160))
  check('crash output returned', crashed.output.includes('Error: boom'), crashed.output)
  const never = await call('stop_command', { command: 'mailer', project: 'Shop' })
  check('stop on a never-started command', never.data?.status === 'stopped' && /not running/.test(never.data.note ?? ''))

  // ---- groups: like the group buttons, a restart only touches what was running or crashed
  const groupAmbiguous = await call('restart_group', { group: 'Queue workers' })
  check('group name in two projects is an error naming both', groupAmbiguous.error && groupAmbiguous.text.includes('Shop') && groupAmbiguous.text.includes('Blog'), groupAmbiguous.text)
  const idle = await call('restart_group', { group: 'Queue workers', project: 'Shop' })
  check('restart_group with nothing running restarts nothing', idle.data?.restarted?.length === 0 && /nothing was restarted/.test(idle.data.note ?? ''), idle.text.slice(0, 200))

  const groupStart = await call('start_group', { group: 'queue workers', project: 'Shop' })
  const startedNames = groupStart.data?.started ?? []
  check('start_group starts every command in it', startedNames.length === 2 && groupStart.data.commands.every((c) => c.status === 'running'), startedNames.join(', '))
  const rtGroup = await runtime()
  check('the window sees the group running', rtGroup['c-queue']?.status === 'running' && Object.values(rtGroup).filter((r) => r.status === 'running').length === 2)
  const mailer = await call('start_command', { command: 'mailer', project: 'Shop' })
  const stoppedOnPurpose = await call('stop_command', { command: 'second queue', project: 'Shop' })
  check('a command in the group stopped on purpose', stoppedOnPurpose.data?.status === 'stopped')

  const queueBefore = groupStart.data.commands.find((c) => c.id === 'c-queue').pid
  const groupRestart = await call('restart_group', { group: 'Queue workers', project: shopDir })
  const queueAfter = groupRestart.data?.commands?.find((c) => c.id === 'c-queue')
  check('restart_group restarts the running command', JSON.stringify(groupRestart.data?.restarted) === '["queue"]' && queueAfter?.status === 'running' && queueAfter.pid !== queueBefore, `${queueBefore} -> ${queueAfter?.pid}`)
  check('restart_group leaves a command stopped on purpose alone', groupRestart.data?.commands?.find((c) => c.name === 'second queue')?.status === 'stopped')
  check('restart_group leaves other groups alone', (await runtime())[mailer.data?.id]?.pid === mailer.data?.pid && mailer.data?.status === 'running')

  const groupStop = await call('stop_group', { group: 'g-workers' })
  check('stop_group by id stops what was running', JSON.stringify(groupStop.data?.stopped) === '["queue"]' && groupStop.data.commands.every((c) => c.status === 'stopped'))
  check('stop_group: process is gone', !alive(queueAfter?.pid))
  check('stop_group again says nothing was running', /Nothing in it was running/.test((await call('stop_group', { group: 'g-workers' })).data?.note ?? ''))

  check('"Ungrouped" needs the project', (await call('start_group', { group: 'Ungrouped' })).error)
  const loose = await call('start_group', { group: 'ungrouped', project: 'Shop' })
  check('start_group on ungrouped commands', loose.data?.group?.name === 'Ungrouped' && loose.data.started?.length === 2, (loose.data?.started ?? []).join(', '))
  check('start_group reports a command that exited at once', loose.data?.commands?.find((c) => c.name === 'once')?.status === 'exited')
  check('start_group returns the output of one that crashed', loose.data?.commands?.find((c) => c.name === 'node crash.js')?.exit_code === 3 && loose.text.includes('Error: boom'), loose.text.slice(-200))
  const mailStop = await call('stop_group', { group: 'Mail', project: 'Shop' })
  check('stop_group by name', JSON.stringify(mailStop.data?.stopped) === '["mailer"]')

  // ---- adding Commander to the agents' own settings files (in the fake home folder)
  const agents = () => page.evaluate(() => window.api.agents())
  const states = async () => Object.fromEntries((await agents()).map((a) => [a.id, a.state]))
  /** Resolves to null on success, or the error message. */
  const agentCall = (fn, id) => page.evaluate(({ fn, id }) => window.api[fn](id), { fn, id }).then(() => null, (err) => err.message)
  const bearer = () => `Bearer ${status.token}`
  const initial = await states()
  check('agents found, none added yet', JSON.stringify(initial) === '{"claude":"not-added","codex":"not-added","antigravity":"not-added"}', JSON.stringify(initial))

  check('add to Claude Code', (await agentCall('addToAgent', 'claude')) === null && (await states()).claude === 'added')
  const claudeNow = JSON.parse(fs.readFileSync(claudeFile, 'utf8'))
  const claudeEntry = claudeNow.mcpServers?.commander
  check('Claude Code: user-wide http entry with the token', claudeEntry?.type === 'http' && claudeEntry.url === status.url && claudeEntry.headers?.Authorization === bearer())
  check('Claude Code: everything else kept', claudeNow.numStartups === 7 && claudeNow.mcpServers.solo?.command === 'C:\\Solo\\mcp.exe' && Boolean(claudeNow.projects?.['C:/work']))

  check('add to Codex', (await agentCall('addToAgent', 'codex')) === null && (await states()).codex === 'added')
  const codexNow = fs.readFileSync(codexFile, 'utf8')
  const codexEntry = parseToml(codexNow).mcp_servers?.commander
  check('Codex: [mcp_servers.commander] with url and Authorization header', codexEntry?.url === status.url && codexEntry.http_headers?.Authorization === bearer())
  check('Codex: placed after the other MCP servers', codexNow.indexOf('[mcp_servers.aws-mcp]') < codexNow.indexOf('[mcp_servers.commander]') && codexNow.indexOf('[mcp_servers.commander]') < codexNow.indexOf('[projects.'))
  const ourBlock = /\n\[mcp_servers\.commander\]\nurl = [^\n]*\nhttp_headers = [^\n]*\n/
  check('Codex: nothing else changed, comments included', codexNow.replace(ourBlock, '') === codexOriginal)

  // ---- the dialog: a row per agent, and Add for Antigravity from the window
  await page.locator('.agents-button').click()
  await page.waitForSelector('.modal .agent-row')
  const rowText = async (name) => (await page.locator('.agent-row', { hasText: name }).innerText()).replace(/\s+/g, ' ')
  check('dialog lists the agents and their state', (await rowText('Claude Code')).includes('Added') && (await rowText('Antigravity')).includes('Not added'))
  await page.locator('.agent-row', { hasText: 'Antigravity' }).getByRole('button', { name: 'Add' }).click()
  await page.locator('.toast', { hasText: 'Restart Antigravity' }).waitFor({ timeout: 5000 }).catch(() => null)
  check('Add from the dialog says what to do next', await page.locator('.toast', { hasText: 'Restart Antigravity to use it' }).isVisible())
  const antigravityNow = JSON.parse(fs.readFileSync(antigravityFile, 'utf8'))
  check('Antigravity: serverUrl and header in mcp_config.json', antigravityNow.mcpServers?.commander?.serverUrl === status.url && antigravityNow.mcpServers.commander.headers?.Authorization === bearer())
  await waitFor('Antigravity row updated', async () => (await rowText('Antigravity')).includes('Added'), 5000).catch(() => null)
  check('dialog shows Antigravity as added', (await rowText('Antigravity')).includes('Added'))
  await page.screenshot({ path: path.join(shots, '5-agents-dialog.png') })

  check('remove from Claude Code restores the file exactly', (await agentCall('removeFromAgent', 'claude')) === null && fs.readFileSync(claudeFile, 'utf8') === claudeOriginal)

  // ---- turning it off and on
  await page.getByRole('button', { name: 'Turn off' }).click()
  await waitFor('server off', async () => (await mcpStatus()).state === 'off', 5000)
  check('turned off: connection refused', (await rawRequest(port, { headers: auth })).status === 0)
  check('turned off: saved', JSON.parse(fs.readFileSync(path.join(dataDir, 'mcp.json'), 'utf8')).enabled === false)
  check('turned off: sidebar says Off', (await page.locator('.agents-detail').innerText()) === 'Off')
  await page.getByRole('button', { name: 'Turn on' }).click()
  status = await waitFor('server back on', async () => {
    const s = await mcpStatus()
    return s.state === 'listening' ? s : null
  }, 5000)
  await client.close().catch(() => {})
  client = await connect(status)
  check('turned on again: tools work', (await call('list_projects')).data?.length === 2)

  // ---- the new random port makes the agents' entries out of date
  const afterPortChange = await states()
  check('a new address makes added agents out of date', afterPortChange.codex === 'outdated' && afterPortChange.antigravity === 'outdated', JSON.stringify(afterPortChange))
  const updateButton = page.locator('.agent-row', { hasText: 'Antigravity' }).getByRole('button', { name: 'Update' })
  await updateButton.waitFor({ timeout: 5000 }).catch(() => null)
  await updateButton.click()
  await waitFor('Antigravity updated', async () => (await states()).antigravity === 'added', 5000).catch(() => null)
  check('Update from the dialog', JSON.parse(fs.readFileSync(antigravityFile, 'utf8')).mcpServers?.commander?.serverUrl === status.url)
  const codexUpdate = await agentCall('addToAgent', 'codex')
  const codexUpdated = fs.readFileSync(codexFile, 'utf8')
  check('Codex update keeps a single entry', codexUpdate === null && codexUpdated.split('[mcp_servers.commander]').length === 2 && parseToml(codexUpdated).mcp_servers?.commander?.url === status.url)
  check('remove from Codex restores the file exactly', (await agentCall('removeFromAgent', 'codex')) === null && fs.readFileSync(codexFile, 'utf8') === codexOriginal)

  // ---- a settings file that can't be read is reported and never overwritten
  fs.writeFileSync(antigravityFile, '{ broken')
  const broken = (await agents()).find((a) => a.id === 'antigravity')
  const brokenAdd = await agentCall('addToAgent', 'antigravity')
  check('an unreadable settings file is reported and left alone', broken?.state === 'error' && Boolean(brokenAdd) && fs.readFileSync(antigravityFile, 'utf8') === '{ broken', brokenAdd ?? 'no error')

  // ---- an agent that isn't installed
  fs.renameSync(path.join(agentHome, '.codex'), path.join(agentHome, '.codex-off'))
  check('an agent that is not installed shows as not found', (await states()).codex === 'not-found' && Boolean(await agentCall('addToAgent', 'codex')))
  fs.renameSync(path.join(agentHome, '.codex-off'), path.join(agentHome, '.codex'))
  await page.keyboard.press('Escape')
} catch (err) {
  failed = true
  console.error('ERROR', err)
  try {
    await (await app.firstWindow()).screenshot({ path: path.join(shots, 'mcp-error.png') })
  } catch {}
} finally {
  await client?.close().catch(() => {})
  await app.close()
  await new Promise((r) => setTimeout(r, 1500))
  const leftovers = [...seenPids].filter(alive)
  check('quitting leaves no processes behind', leftovers.length === 0, leftovers.join(', '))
  for (const pid of leftovers) {
    try {
      process.kill(pid)
    } catch {}
  }
  fs.rmSync(work, { recursive: true, force: true })
  console.log(`\n${results.filter((r) => r.startsWith('PASS')).length} passed, ${results.filter((r) => r.startsWith('FAIL')).length} failed`)
  process.exit(failed ? 1 : 0)
}
