// End-to-end check of closing to the system tray (Windows): the window hides, commands keep running,
// opening Commander again brings it back with nothing missing, and quitting still stops everything.
// Run with `npm run test:tray` (builds first). Uses a temporary data folder, never your real one.
import { spawn } from 'node:child_process'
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
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-tray-'))
const projectDir = path.join(work, 'project')
fs.mkdirSync(shots, { recursive: true })
fs.mkdirSync(projectDir, { recursive: true })
// Numbered lines, so a gap or a repeat in the terminal shows.
fs.writeFileSync(path.join(projectDir, 'ticker.js'), `let n = 0\nsetInterval(() => console.log('tick ' + ++n), 50)\n`)

const results = []
let failed = false
function check(label, ok, detail = '') {
  results.push(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `  (${detail})` : ''}`)
  console.log(results[results.length - 1])
  if (!ok) failed = true
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
async function waitFor(label, fn, timeout = 15000) {
  const start = Date.now()
  while (Date.now() - start < timeout) {
    const value = await fn()
    if (value) return value
    await wait(100)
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

// COMMANDER_EXE=path\to\Commander.exe tests a packaged build instead of the source build.
const packagedExe = process.env.COMMANDER_EXE
console.log(packagedExe ? `Testing packaged app: ${packagedExe}` : 'Testing source build (out/)')
const executable = packagedExe || electronPath
const args = packagedExe ? [] : ['.']
/** A data folder with one project and the tray notice already marked as shown, so no test notice pops up. */
function dataFolder(name, settings) {
  const dir = path.join(work, name)
  fs.mkdirSync(dir, { recursive: true })
  const command = { id: 'c-ticker', name: 'ticker', command: 'node ticker.js', workingDir: '', env: {}, autoStart: true, autoRestart: false }
  fs.writeFileSync(
    path.join(dir, 'commander.json'),
    JSON.stringify({ version: 1, projects: [{ id: 'p-1', name: 'Ticker', path: projectDir, commands: [command], groups: [] }] })
  )
  fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ trayNoticeShown: true, ...settings }))
  return dir
}
const environment = (dataDir) => ({ ...process.env, COMMANDER_USER_DATA: dataDir, COMMANDER_NO_CONFIRM: '1', COMMANDER_MCP_PORT: '0' })

let app = null
try {
  // ---- closing hides, and everything keeps running
  const dataDir = dataFolder('data', {})
  app = await electron.launch({ executablePath: executable, args, cwd: root, env: environment(dataDir) })
  let page = await app.firstWindow()
  await page.setViewportSize({ width: 1300, height: 800 }).catch(() => {})
  await page.waitForSelector('.app')
  const windowState = () =>
    app.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0]
      return win && !win.isDestroyed() ? { visible: win.isVisible(), minimized: win.isMinimized() } : null
    })
  const closeWindow = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close())
  const runtime = () => page.evaluate(() => window.api.getRuntime())
  const rows = async () => (await page.locator('.xterm-rows').innerText()).split('\n')
  const ticks = async () => (await rows()).map((line) => /^tick (\d+)\s*$/.exec(line)?.[1]).filter(Boolean).map(Number)
  const terminal = page.locator('.term-host')
  const scroll = async (dy) => {
    const box = await terminal.boundingBox()
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await page.mouse.wheel(0, dy)
    await wait(300)
  }

  await page.evaluate(() => window.api.start('c-ticker'))
  await waitFor('enough output to scroll', async () => ((await ticks()).at(-1) ?? 0) > 120)
  const running = (await runtime())['c-ticker']
  // Scroll up a little, to check that coming back keeps the place.
  await scroll(-400)
  const topBefore = (await ticks())[0]

  await closeWindow()
  await wait(500)
  const hidden = await windowState()
  check('closing hides the window', hidden !== null && hidden.visible === false, JSON.stringify(hidden))
  check('the command keeps running', alive(running.pid) && (await runtime())['c-ticker'].status === 'running')

  // ---- a hidden page gets no output, but the command keeps printing
  await page.evaluate(() => {
    window.__outputs = 0
    window.api.onOutput(() => window.__outputs++)
  })
  await wait(1500)
  check('no output is sent to the hidden page', (await page.evaluate(() => window.__outputs)) === 0, String(await page.evaluate(() => window.__outputs)))

  // ---- opening Commander again brings the running one back
  const second = spawn(executable, args, { cwd: root, env: environment(dataDir), stdio: 'ignore' })
  const secondExit = await Promise.race([new Promise((r) => second.once('exit', r)), wait(15000).then(() => 'still running')])
  check('opening it again does not start a second Commander', secondExit !== 'still running', String(secondExit))
  await waitFor('window shown again', async () => (await windowState())?.visible === true, 10000).catch(() => null)
  check('opening it again shows the window', (await windowState())?.visible === true)

  // ---- the terminal catches up with nothing missing or repeated, and keeps its place
  await wait(800)
  check('the scroll position is kept', (await ticks())[0] === topBefore, `${topBefore} -> ${(await ticks())[0]}`)
  // Typing jumps to the bottom (the command ignores the key).
  await terminal.click()
  await page.keyboard.press('End')
  await wait(300)
  const latest = (await ticks()).at(-1) ?? 0
  check('what was printed while hidden has arrived', latest > topBefore + 60, `${topBefore} at the top before hiding, ${latest} at the bottom now`)
  await waitFor('live output continues', async () => ((await ticks()).at(-1) ?? 0) > latest + 10, 10000).catch(() => null)
  check('live output continues', ((await ticks()).at(-1) ?? 0) > latest + 10, `${latest} -> ${(await ticks()).at(-1)}`)
  // Read the whole scrollback, page by page from the bottom.
  const seen = []
  for (let i = 0; i < 60; i++) {
    const visible = await ticks()
    seen.unshift(...visible.filter((n) => !seen.includes(n)))
    if (visible[0] === 1) break
    await scroll(-400)
  }
  const gaps = seen.filter((n, i) => i > 0 && n !== seen[i - 1] + 1)
  check('every line from before, during and after is there once', seen[0] === 1 && gaps.length === 0, `${seen[0]}..${seen.at(-1)}, ${seen.length} lines, gaps at ${gaps.join(', ') || 'none'}`)
  await page.screenshot({ path: path.join(shots, '6-after-tray.png') })

  // ---- quitting while hidden stops everything
  await closeWindow()
  await wait(300)
  check('hidden again', (await windowState())?.visible === false)
  const exited = new Promise((r) => app.process().once('exit', r))
  await app.close()
  await Promise.race([exited, wait(10000)])
  check('quitting from the tray stops the command', !alive(running.pid), String(running.pid))
  app = null

  // ---- the "Keep running when the window is closed" setting turned off: closing quits
  app = await electron.launch({ executablePath: executable, args, cwd: root, env: environment(dataFolder('data-off', { closeToTray: false })) })
  page = await app.firstWindow()
  await page.waitForSelector('.app')
  const closed = new Promise((r) => app.process().once('exit', () => r('exited')))
  await closeWindow().catch(() => {})
  const outcome = await Promise.race([closed, wait(8000).then(() => 'still running')])
  check('with the setting off, closing quits', outcome === 'exited', outcome)
  if (outcome === 'exited') app = null
} catch (err) {
  failed = true
  console.error('ERROR', err)
  try {
    await (await app.firstWindow()).screenshot({ path: path.join(shots, 'tray-error.png') })
  } catch {}
} finally {
  await app?.close().catch(() => {})
  await wait(1000)
  fs.rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 })
  console.log(`\n${results.filter((r) => r.startsWith('PASS')).length} passed, ${results.filter((r) => r.startsWith('FAIL')).length} failed`)
  process.exit(failed ? 1 : 0)
}
