'use strict'

// The Windows taskbar's version of the dock badge: a red disc with the count
// over the app's taskbar button (BrowserWindow.setOverlayIcon), "9+" past 9
// like the web's Tasks chip. Drawn here as a PNG (a 5×7 pixel font, no
// canvas, no image files), 16 px and a 32 px copy for high-DPI screens.
// Pure apart from createOverlaySetter, so it is unit-testable
// (test/badge-overlay.test.js).

const zlib = require('node:zlib')

const CAP = 9 // the web's BADGE_CAP: more than this reads "9+"
const FILL = [217, 45, 32] // red, white digits
const GLYPHS = {
  0: ['01110', '10001', '10001', '10001', '10001', '10001', '01110'],
  1: ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
  2: ['01110', '10001', '00001', '00010', '00100', '01000', '11111'],
  3: ['11110', '00001', '00001', '01110', '00001', '00001', '11110'],
  4: ['00010', '00110', '01010', '10010', '11111', '00010', '00010'],
  5: ['11111', '10000', '11110', '00001', '00001', '10001', '01110'],
  6: ['00110', '01000', '10000', '11110', '10001', '10001', '01110'],
  7: ['11111', '00001', '00010', '00100', '01000', '01000', '01000'],
  8: ['01110', '10001', '10001', '01110', '10001', '10001', '01110'],
  9: ['01110', '10001', '10001', '01111', '00001', '00010', '01100'],
  '+': ['00000', '00100', '00100', '11111', '00100', '00100', '00000'],
}

function overlayLabel (n) {
  const count = Math.trunc(Number(n))
  if (!Number.isFinite(count) || count <= 0) return ''
  return count > CAP ? `${CAP}+` : String(count)
}

// The overlay as RGBA rows: an anti-aliased disc filling the square, the
// label centred on it in white, one font pixel per `size / 16` pixels.
function overlayPixels (label, size) {
  const px = Buffer.alloc(size * size * 4)
  const r = size / 2
  const SUB = 4
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let inside = 0
      for (let sy = 0; sy < SUB; sy++) {
        for (let sx = 0; sx < SUB; sx++) {
          const dx = x + (sx + 0.5) / SUB - r
          const dy = y + (sy + 0.5) / SUB - r
          if (dx * dx + dy * dy <= r * r) inside++
        }
      }
      const i = (y * size + x) * 4
      px[i] = FILL[0]; px[i + 1] = FILL[1]; px[i + 2] = FILL[2]
      px[i + 3] = Math.round((inside / (SUB * SUB)) * 255)
    }
  }
  const scale = Math.max(1, Math.round(size / 16))
  const chars = [...label].filter((c) => GLYPHS[c])
  const width = (chars.length * 6 - 1) * scale
  const left = Math.round((size - width) / 2)
  const top = Math.round((size - 7 * scale) / 2)
  chars.forEach((c, n) => {
    GLYPHS[c].forEach((row, gy) => {
      for (let gx = 0; gx < 5; gx++) {
        if (row[gx] !== '1') continue
        for (let oy = 0; oy < scale; oy++) {
          for (let ox = 0; ox < scale; ox++) {
            const x = left + (n * 6 + gx) * scale + ox
            const y = top + gy * scale + oy
            if (x < 0 || y < 0 || x >= size || y >= size) continue
            const i = (y * size + x) * 4
            px[i] = 255; px[i + 1] = 255; px[i + 2] = 255; px[i + 3] = 255
          }
        }
      }
    })
  })
  return px
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  return c >>> 0
})

function crc32 (buf) {
  let c = 0xffffffff
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function chunk (type, data) {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length)
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(body))
  return Buffer.concat([len, body, crc])
}

// The overlay for a count as PNG bytes, size × size; null at 0.
function overlayPng (n, size = 16) {
  const label = overlayLabel(n)
  if (!label) return null
  const px = overlayPixels(label, size)
  const raw = Buffer.alloc((size * 4 + 1) * size)
  for (let y = 0; y < size; y++) px.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4)
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(size, 0)
  ihdr.writeUInt32BE(size, 4)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 6 // RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

// setOverlay(n) for the app badge (badge.js): on Windows, the overlay on the
// main window's taskbar button; elsewhere nothing (the dock badge is it).
function createOverlaySetter ({ platform, nativeImage, getWindow }) {
  if (platform !== 'win32') return () => {}
  const images = new Map()
  return (n) => {
    const win = getWindow()
    if (!win || win.isDestroyed() || typeof win.setOverlayIcon !== 'function') return
    const label = overlayLabel(n)
    if (!label) return win.setOverlayIcon(null, '')
    let image = images.get(label)
    if (!image) {
      image = nativeImage.createFromBuffer(overlayPng(n, 16), { scaleFactor: 1 })
      image.addRepresentation({ scaleFactor: 2, buffer: overlayPng(n, 32) })
      images.set(label, image)
    }
    win.setOverlayIcon(image, `${n} open ${n === 1 ? 'task' : 'tasks'}`)
  }
}

module.exports = { CAP, overlayLabel, overlayPixels, overlayPng, createOverlaySetter }
