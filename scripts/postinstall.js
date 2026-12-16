// Only for macOS, where Commander has never been tested. node-pty 1.1.0 ships its macOS `spawn-helper`
// without the executable bit, which should make every command fail with "posix_spawnp failed". Restore it
// after install. Nothing to do on Windows.
const fs = require('node:fs')
const path = require('node:path')

if (process.platform === 'darwin') {
  const prebuilds = path.join(__dirname, '..', 'node_modules', 'node-pty', 'prebuilds')
  for (const dir of fs.existsSync(prebuilds) ? fs.readdirSync(prebuilds) : []) {
    const helper = path.join(prebuilds, dir, 'spawn-helper')
    if (fs.existsSync(helper)) fs.chmodSync(helper, 0o755)
  }
}
