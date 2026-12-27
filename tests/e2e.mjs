// End-to-end check of the built app: drives the real Electron window with Playwright.
// Run with `npm run test:e2e` (builds first). Uses a temporary data folder, never your real one.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import { _electron as electron } from 'playwright-core'

const require = createRequire(import.meta.url)
const electronPath = require('electron')
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const shots = path.join(root, 'test-results')
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-e2e-'))
const dataDir = path.join(work, 'data')
const projectDir = path.join(work, 'project')
const pidDir = path.join(projectDir, 'pids')

fs.mkdirSync(shots, { recursive: true })
fs.mkdirSync(path.join(projectDir, 'sub'), { recursive: true })

// Test commands: a ticking worker (optionally ignoring Ctrl+C), a .cmd wrapper,
// a process that spawns a stubborn child, and one that crashes.
fs.writeFileSync(
  path.join(projectDir, 'worker.js'),
  `const fs = require('fs'), path = require('path')
const name = process.argv[2] || 'worker'
fs.mkdirSync(path.join(__dirname, 'pids'), { recursive: true })
fs.writeFileSync(path.join(__dirname, 'pids', name + '.pid'), String(process.pid))
if (name.startsWith('stubborn')) process.on('SIGINT', () => console.log(name + ' ignores Ctrl+C'))
console.log('\\x1b[32m' + name + '\\x1b[0m started pid ' + process.pid + ' cwd ' + process.cwd() + ' FOO=' + (process.env.FOO || ''))
let n = 0
setInterval(() => console.log(name + ' tick ' + ++n), 400)
`
)
fs.writeFileSync(path.join(projectDir, 'wrapper.cmd'), '@echo off\r\nnode "%~dp0worker.js" batch\r\n')
fs.writeFileSync(
  path.join(projectDir, 'spawner.js'),
  `const { spawn } = require('child_process'), path = require('path')
process.on('SIGINT', () => console.log('spawner ignores Ctrl+C'))
const child = spawn(process.execPath, [path.join(__dirname, 'worker.js'), 'stubborn-child'], { stdio: 'inherit' })
console.log('spawner pid ' + process.pid + ' child pid ' + child.pid)
setInterval(() => {}, 1000)
`
)
fs.writeFileSync(
  path.join(projectDir, 'crash.js'),
  `console.log('crash: exiting with code 3'); setTimeout(() => process.exit(3), 300)\n`
)

const results = []
let failed = false

function check(label, ok, detail = '') {
  results.push(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `  (${detail})` : ''}`)
  console.log(results[results.length - 1])
  if (!ok) failed = true
}

async function waitFor(label, fn, timeout = 15000) {
  const start = Date.now()
  let last
  while (Date.now() - start < timeout) {
    last = await fn()
    if (last) return last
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

const readPid = (name) => Number(fs.readFileSync(path.join(pidDir, `${name}.pid`), 'utf8'))

/** Drags like a person: press, nudge, glide over in steps, release. SortableJS needs the movement. */
async function drag(page, source, target, offsetY = 6) {
  const s = await source.boundingBox()
  const t = await target.boundingBox()
  await page.mouse.move(s.x + s.width / 2, s.y + s.height / 2)
  await page.mouse.down()
  await page.mouse.move(s.x + s.width / 2, s.y + s.height / 2 - 8, { steps: 4 })
  await page.mouse.move(t.x + t.width / 2, t.y + t.height / 2 + offsetY, { steps: 20 })
  await page.waitForTimeout(150)
  await page.mouse.up()
}

// COMMANDER_EXE=path\to\Commander.exe tests a packaged build instead of the source build.
const packagedExe = process.env.COMMANDER_EXE
console.log(packagedExe ? `Testing packaged app: ${packagedExe}` : 'Testing source build (out/)')
const app = await electron.launch({
  executablePath: packagedExe || electronPath,
  args: packagedExe ? [] : ['.'],
  cwd: root,
  // A free port for the MCP server, so the test never clashes with a Commander that is already open.
  env: { ...process.env, COMMANDER_USER_DATA: dataDir, COMMANDER_NO_CONFIRM: '1', COMMANDER_MCP_PORT: '0' }
})

try {
  const page = await app.firstWindow()
  await page.setViewportSize({ width: 1400, height: 860 }).catch(() => {})
  await page.waitForSelector('.app')
  const api = (fn, ...args) => page.evaluate(fn, ...args)
  const config = () => api(() => window.api.getConfig())
  const runtime = () => api(() => window.api.getRuntime())

  // ---- create a project, a group and a command through the UI
  await page.getByRole('button', { name: 'Add a project' }).first().click()
  await page.getByPlaceholder('Defaults to the folder name').fill('E2E Project')
  await page.getByPlaceholder('C:\\path\\to\\project').fill(projectDir)
  await page.getByRole('button', { name: 'Add project' }).click()
  await page.waitForSelector('.panel-title:has-text("E2E Project")')
  check('project created from the dialog', (await config()).projects.length === 1)

  await page.getByTitle('Add a group').click()
  await page.getByPlaceholder('e.g. Queue workers').fill('Workers')
  await page.keyboard.press('Enter')
  await page.waitForSelector('.group-name:has-text("Workers")')

  await page.getByTitle('Add a command').click()
  await page.getByPlaceholder('e.g. queue:work').fill('worker-a')
  await page.locator('.modal select').selectOption({ label: 'Workers' })
  await page.getByPlaceholder('e.g. php artisan queue:work').fill('node worker.js a')
  await page.getByRole('button', { name: 'Add command' }).click()
  await page.waitForSelector('.cmd-row:has-text("worker-a")')

  let cfg = await config()
  const projectId = cfg.projects[0].id
  const workersId = cfg.projects[0].groups[0].id
  check('command created in the chosen group', cfg.projects[0].groups[0].commands[0]?.name === 'worker-a')

  // ---- the rest through the API
  const frontendId = await api(({ p }) => window.api.createGroup(p, 'Frontend'), { p: projectId })
  const base = { workingDir: '', env: {}, autoStart: true, autoRestart: false }
  const add = (groupId, input) =>
    api(({ p, g, i }) => window.api.createCommand(p, g, i), { p: projectId, g: groupId, i: { ...base, ...input } })
  await add(workersId, { name: 'worker-b', command: 'node worker.js b' })
  await add(frontendId, { name: 'web', command: 'node ..\\worker.js web', workingDir: 'sub', env: { FOO: 'bar' } })
  // Explicit .\ so it also works where NoDefaultCurrentDirectoryInExePath is set.
  await add(null, { name: 'batch', command: '.\\wrapper.cmd' })
  await add(null, { name: 'tree', command: 'node spawner.js' })
  await add(null, { name: 'crash', command: 'node crash.js', autoStart: false, autoRestart: true })
  cfg = await config()
  const ids = Object.fromEntries(
    [...cfg.projects[0].commands, ...cfg.projects[0].groups.flatMap((g) => g.commands)].map((c) => [c.name, c.id])
  )

  // ---- start the project: everything marked "Start with the project"
  await page.getByRole('button', { name: 'Start', exact: true }).first().click()
  const autoStarted = ['worker-a', 'worker-b', 'web', 'batch', 'tree']
  await waitFor('auto-start commands running', async () => {
    const rt = await runtime()
    return autoStarted.every((n) => rt[ids[n]]?.status === 'running' && rt[ids[n]].pid)
  })
  const rt0 = await runtime()
  check('Start runs the auto-start commands', autoStarted.every((n) => rt0[ids[n]]?.status === 'running'))
  check('one-off command left alone', (rt0[ids.crash]?.status ?? 'stopped') === 'stopped')
  await waitFor('pid files', () => ['a', 'b', 'web', 'batch', 'stubborn-child'].every((n) => fs.existsSync(path.join(pidDir, `${n}.pid`))))

  // ---- terminal shows the selected command's output, with its folder and env
  await page.locator('.cmd-row', { hasText: 'web' }).click()
  await waitFor('web output', async () => (await page.locator('.xterm-rows').innerText()).includes('web tick'))
  const webText = await page.locator('.xterm-rows').innerText()
  // Long lines wrap across terminal rows, so look at the text with the row breaks removed.
  const webFlat = webText.replace(/\n/g, '')
  check('terminal shows live output', webText.includes('web tick'))
  check('working folder and env applied', webFlat.includes(`${path.sep}sub FOO=bar`), webText.split('\n')[0])
  await page.screenshot({ path: path.join(shots, '1-running.png') })

  // ---- group restart: only the Workers group restarts
  const before = { a: rt0[ids['worker-a']].pid, b: rt0[ids['worker-b']].pid, web: rt0[ids.web].pid }
  const oldWorkerPids = [readPid('a'), readPid('b')]
  await page.locator(`[data-group-id="${workersId}"] .group-actions button[title^="Restart"]`).click()
  await waitFor('workers restarted', async () => {
    const rt = await runtime()
    return (
      rt[ids['worker-a']].status === 'running' &&
      rt[ids['worker-b']].status === 'running' &&
      rt[ids['worker-a']].pid &&
      rt[ids['worker-b']].pid &&
      rt[ids['worker-a']].pid !== before.a &&
      rt[ids['worker-b']].pid !== before.b
    )
  })
  const rt1 = await runtime()
  check('restart group: its commands got new processes', rt1[ids['worker-a']].pid !== before.a && rt1[ids['worker-b']].pid !== before.b)
  check('restart group: other groups untouched', rt1[ids.web].pid === before.web && rt1[ids.web].status === 'running')
  check('restart group: old worker processes are gone', oldWorkerPids.every((pid) => !alive(pid)), oldWorkerPids.join(', '))
  await page.locator('.cmd-row', { hasText: 'worker-a' }).click()
  await page.waitForTimeout(600)
  await page.screenshot({ path: path.join(shots, '2-after-group-restart.png') })

  // ---- stopping a .cmd wrapper answers "Terminate batch job (Y/N)?" instead of waiting for the kill
  const batchWorker = readPid('batch')
  let t = Date.now()
  await api(({ id }) => window.api.stop(id), { id: ids.batch })
  const batchStop = Date.now() - t
  check('batch command stops promptly', batchStop < 2500, `${batchStop} ms`)
  check('batch command child process is gone', !alive(batchWorker))

  // ---- a process tree that ignores Ctrl+C is killed after the grace period
  const stubborn = readPid('stubborn-child')
  t = Date.now()
  await api(({ id }) => window.api.stop(id), { id: ids.tree })
  const treeStop = Date.now() - t
  const rt2 = await runtime()
  check('stubborn tree stopped', rt2[ids.tree].status === 'stopped', `${treeStop} ms`)
  check('stubborn grandchild killed with the tree', !alive(stubborn), String(stubborn))

  // ---- auto-restart after a crash, and Stop cancels the pending restart
  await api(({ id }) => window.api.start(id), { id: ids.crash })
  const crashed = await waitFor('crash reported', async () => {
    const info = (await runtime())[ids.crash]
    return info?.status === 'crashed' && info.restartAt ? info : null
  })
  check('crash shows exit code and a scheduled restart', crashed.exitCode === 3)
  await waitFor('auto-restarted', async () => {
    const info = (await runtime())[ids.crash]
    return info.startedAt && info.startedAt > crashed.endedAt
  })
  check('crashed command restarted automatically', true)
  await api(({ id }) => window.api.stop(id), { id: ids.crash })
  await page.waitForTimeout(2500)
  const rt3 = await runtime()
  check('Stop cancels auto-restart', rt3[ids.crash].restartAt === null && rt3[ids.crash].status !== 'running', rt3[ids.crash].status)

  // ---- a command Windows can't start (its command line is too long) fails without being retried
  if (process.platform === 'win32') {
    const tooLong = await add(null, { name: 'too-long', command: `echo ${'x'.repeat(33000)}`, autoStart: false, autoRestart: true })
    await api(({ id }) => window.api.start(id), { id: tooLong })
    const refused = await waitFor('failed start reported', async () => {
      const info = (await runtime())[tooLong]
      return info?.status === 'crashed' ? info : null
    })
    check("a command that can't start fails and isn't retried", refused.exitCode === null && refused.restartAt === null, JSON.stringify(refused))
    await api(({ p, id }) => window.api.deleteCommand(p, id), { p: projectId, id: tooLong })
  }

  // ---- drag a command from Ungrouped into the Frontend group
  await drag(
    page,
    page.locator('.cmd-row', { hasText: 'batch' }),
    page.locator(`[data-group-id="${frontendId}"] .cmd-row`, { hasText: 'web' })
  )
  await waitFor('drop saved', async () => {
    const group = (await config()).projects[0].groups.find((g) => g.id === frontendId)
    return group.commands.some((c) => c.name === 'batch')
  }, 5000).catch(() => null)
  cfg = await config()
  const frontend = cfg.projects[0].groups.find((g) => g.id === frontendId)
  check('drag and drop moves a command into another group', frontend.commands.some((c) => c.name === 'batch'), frontend.commands.map((c) => c.name).join(', '))
  const savedFrontend = JSON.parse(fs.readFileSync(path.join(dataDir, 'commander.json'), 'utf8')).projects[0].groups.find((g) => g.id === frontendId)
  check('the move is saved to disk', savedFrontend.commands.some((c) => c.name === 'batch'))
  check('the moved command is no longer ungrouped', !cfg.projects[0].commands.some((c) => c.name === 'batch'))

  // ---- drag a group above another
  await page.locator(`[data-group-id="${frontendId}"] .group-header`).hover()
  await drag(
    page,
    page.locator(`[data-group-id="${frontendId}"] .group-grip`),
    page.locator(`[data-group-id="${workersId}"] .group-header`),
    -10
  )
  await page.waitForTimeout(500)
  cfg = await config()
  check('groups can be reordered by dragging', cfg.projects[0].groups[0].id === frontendId, cfg.projects[0].groups.map((g) => g.name).join(', '))

  // ---- take a command out of its group: the empty Ungrouped area appears only while dragging
  for (const name of ['tree', 'crash']) {
    await api(({ p, c, g }) => window.api.moveCommand(p, c, g), { p: projectId, c: ids[name], g: workersId })
  }
  await page.waitForTimeout(300)
  check('empty Ungrouped section is hidden', !(await page.locator('.ungrouped').isVisible()))
  const treeBox = await page.locator('.cmd-row', { hasText: 'tree' }).boundingBox()
  await page.mouse.move(treeBox.x + treeBox.width / 2, treeBox.y + treeBox.height / 2)
  await page.mouse.down()
  await page.mouse.move(treeBox.x + treeBox.width / 2, treeBox.y + treeBox.height / 2 + 8, { steps: 4 })
  const zone = page.locator('.ungrouped .cmd-list')
  await zone.waitFor({ state: 'visible', timeout: 3000 })
  const zoneBox = await zone.boundingBox()
  await page.mouse.move(zoneBox.x + zoneBox.width / 2, zoneBox.y + zoneBox.height / 2, { steps: 20 })
  await page.waitForTimeout(150)
  await page.mouse.up()
  await waitFor('ungrouped drop saved', async () => (await config()).projects[0].commands.some((c) => c.name === 'tree'), 5000).catch(() => null)
  cfg = await config()
  check('dropping on Ungrouped takes a command out of its group', cfg.projects[0].commands.some((c) => c.name === 'tree'), `ungrouped: ${cfg.projects[0].commands.map((c) => c.name).join(', ')}`)

  await page.locator('.cmd-row', { hasText: 'worker-b' }).click()
  await page.waitForTimeout(500)
  await page.screenshot({ path: path.join(shots, '3-final.png') })

  // ---- the command dialog, for a visual check
  await page.locator('.cmd-row', { hasText: 'web' }).dblclick()
  await page.waitForSelector('.modal')
  await page.screenshot({ path: path.join(shots, '4-edit-dialog.png') })
  await page.keyboard.press('Escape')
} catch (err) {
  failed = true
  console.error('ERROR', err)
  try {
    await (await app.firstWindow()).screenshot({ path: path.join(shots, 'error.png') })
  } catch {}
} finally {
  // Quitting must stop everything that is still running.
  const pids = fs.existsSync(pidDir)
    ? fs.readdirSync(pidDir).map((f) => Number(fs.readFileSync(path.join(pidDir, f), 'utf8')))
    : []
  await app.close()
  await new Promise((r) => setTimeout(r, 1500))
  const leftovers = pids.filter(alive)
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
