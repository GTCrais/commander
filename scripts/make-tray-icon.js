// Renders build/tray.svg to build/tray.ico, in the sizes Windows uses for tray icons (16 px at 100%
// display scaling, up to 64), with Electron.
// Run: npx electron scripts/make-tray-icon.js
const fs = require('node:fs')
const path = require('node:path')
const { app, BrowserWindow } = require('electron')

const SIZES = [16, 20, 24, 28, 32, 40, 48, 64]
const buildDir = path.join(__dirname, '..', 'build')
const svg = fs.readFileSync(path.join(buildDir, 'tray.svg'))

app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false })
  await win.loadURL('data:text/html,<html></html>')
  // A canvas draws the SVG straight at each size and returns plain RGBA pixels.
  const images = await win.webContents.executeJavaScript(`(async () => {
    const img = new Image()
    img.src = 'data:image/svg+xml;base64,${svg.toString('base64')}'
    await img.decode()
    return ${JSON.stringify(SIZES)}.map((size) => {
      const canvas = document.createElement('canvas')
      canvas.width = canvas.height = size
      const ctx = canvas.getContext('2d')
      ctx.drawImage(img, 0, 0, size, size)
      return { size, rgba: Array.from(ctx.getImageData(0, 0, size, size).data), png: canvas.toDataURL('image/png') }
    })
  })()`)
  const out = path.join(buildDir, 'tray.ico')
  fs.writeFileSync(out, ico(images))
  console.log(`wrote ${out} (${SIZES.join(', ')} px)`)
  // TRAY_PREVIEW=folder also writes each size as a PNG, to check them by eye.
  if (process.env.TRAY_PREVIEW) {
    for (const { size, png } of images) {
      fs.writeFileSync(path.join(process.env.TRAY_PREVIEW, `tray-${size}.png`), Buffer.from(png.split(',')[1], 'base64'))
    }
  }
  app.quit()
})

/** An .ico file with one 32-bit bitmap per size. */
function ico(images) {
  const bitmaps = images.map(({ size, rgba }) => {
    const pixels = Buffer.alloc(size * size * 4)
    const maskStride = Math.ceil(size / 32) * 4
    const mask = Buffer.alloc(maskStride * size)
    for (let y = 0; y < size; y++) {
      const row = size - 1 - y // Icon bitmaps are stored bottom row first.
      for (let x = 0; x < size; x++) {
        const from = (y * size + x) * 4
        const to = (row * size + x) * 4
        pixels[to] = rgba[from + 2]
        pixels[to + 1] = rgba[from + 1]
        pixels[to + 2] = rgba[from]
        pixels[to + 3] = rgba[from + 3]
        if (rgba[from + 3] === 0) mask[row * maskStride + (x >> 3)] |= 0x80 >> (x & 7)
      }
    }
    const header = Buffer.alloc(40)
    header.writeUInt32LE(40, 0)
    header.writeInt32LE(size, 4)
    header.writeInt32LE(size * 2, 8) // Colour rows plus mask rows.
    header.writeUInt16LE(1, 12)
    header.writeUInt16LE(32, 14)
    header.writeUInt32LE(pixels.length + mask.length, 20)
    return { size, data: Buffer.concat([header, pixels, mask]) }
  })
  const directory = Buffer.alloc(6 + 16 * bitmaps.length)
  directory.writeUInt16LE(1, 2)
  directory.writeUInt16LE(bitmaps.length, 4)
  let offset = directory.length
  bitmaps.forEach(({ size, data }, i) => {
    const at = 6 + 16 * i
    directory.writeUInt8(size % 256, at)
    directory.writeUInt8(size % 256, at + 1)
    directory.writeUInt16LE(1, at + 4)
    directory.writeUInt16LE(32, at + 6)
    directory.writeUInt32LE(data.length, at + 8)
    directory.writeUInt32LE(offset, at + 12)
    offset += data.length
  })
  return Buffer.concat([directory, ...bitmaps.map((b) => b.data)])
}
