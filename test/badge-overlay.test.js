'use strict'

// The Windows taskbar overlay: a red disc with the count, "9+" past 9.

const test = require('node:test')
const assert = require('node:assert/strict')
const { overlayLabel, overlayPixels, overlayPng, createOverlaySetter } = require('../src/badge-overlay')

test('the label reads like the web\'s Tasks chip', () => {
  assert.deepEqual([0, -1, 'x', 1, 9, 10, 250].map(overlayLabel), ['', '', '', '1', '9', '9+', '9+'])
})

test('a PNG of the asked size, with white digits on an opaque centre and clear corners', () => {
  for (const size of [16, 32]) {
    const png = overlayPng(3, size)
    assert.deepEqual([...png.subarray(1, 4)], [0x50, 0x4e, 0x47]) // "PNG"
    assert.equal(png.readUInt32BE(16), size)
    assert.equal(png.readUInt32BE(20), size)
    const px = overlayPixels('3', size)
    assert.equal(px[3], 0, 'corner is transparent')
    const whites = []
    for (let i = 0; i < px.length; i += 4) if (px[i] === 255 && px[i + 1] === 255 && px[i + 3] === 255) whites.push(i)
    assert.ok(whites.length > 0, 'the digit is drawn')
  }
  assert.equal(overlayPng(0), null)
})

test('the overlay goes on the main window on Windows only, and comes off at 0', () => {
  const calls = []
  const win = { isDestroyed: () => false, setOverlayIcon: (img, text) => calls.push([img && img.label, text]) }
  const nativeImage = {
    createFromBuffer: (buf, { scaleFactor }) => ({ label: `${buf.readUInt32BE(16)}@${scaleFactor}`, addRepresentation (rep) { this.label += `+${rep.buffer.readUInt32BE(16)}@${rep.scaleFactor}` } }),
  }
  const set = createOverlaySetter({ platform: 'win32', nativeImage, getWindow: () => win })
  set(1)
  set(12)
  set(0)
  assert.deepEqual(calls, [['16@1+32@2', '1 open task'], ['16@1+32@2', '12 open tasks'], [null, '']])

  const none = []
  createOverlaySetter({ platform: 'darwin', nativeImage, getWindow: () => ({ setOverlayIcon: () => none.push(1) }) })(3)
  createOverlaySetter({ platform: 'win32', nativeImage, getWindow: () => null })(3)
  assert.deepEqual(none, [])
})
