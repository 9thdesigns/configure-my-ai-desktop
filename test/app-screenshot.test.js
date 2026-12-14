// cmaiDesktop.captureScreen for the app window's "+" menu
// (src/app-screenshot.js): only through the screen-share broker, asking
// first when "Let Manager see your screen" is off, the app window kept out
// of the shot, and nothing at all on a No or a refusal.

const test = require('node:test')
const assert = require('node:assert/strict')
const { createAppScreenshot } = require('../src/app-screenshot')

function broker (result = { status: 'ok' }) {
  const calls = []
  let held = { mime: 'image/png', data: Buffer.from('PNGDATA') }
  return {
    calls,
    request: async (req) => { calls.push(req); return result },
    take: (key) => { calls.push(['take', key]); const h = held; held = null; return h },
  }
}

test('switch on: a screenshot through the broker, as an explicit request, with the app window protected', async () => {
  const b = broker()
  const order = []
  const capture = createAppScreenshot({ screenShare: b, isEnabled: () => true, confirm: async () => { throw new Error('not asked') }, protect: async (fn) => { order.push('protect'); const r = await fn(); order.push('unprotect'); return r } })
  const shot = await capture()
  assert.deepEqual(shot, { data: Buffer.from('PNGDATA').toString('base64'), name: 'Screenshot.png', type: 'image/png' })
  assert.deepEqual(b.calls[0], { reason: 'button', botId: 'app-window', source: 'display' })
  assert.deepEqual(order, ['protect', 'unprotect'])
})

test('switch off: asked first; No captures nothing, Yes turns it on and captures', async () => {
  let on = false
  let answer = false
  const b = broker()
  const capture = createAppScreenshot({ screenShare: b, isEnabled: () => on, enable: () => { on = true }, confirm: async () => answer })
  assert.equal(await capture(), null)
  assert.equal(b.calls.length, 0, 'the broker was never asked')
  assert.equal(on, false)
  answer = true
  assert.ok((await capture()).data)
  assert.equal(on, true)
})

test('a refusal (no Screen Recording permission) offers the settings and returns nothing', async () => {
  const opened = []
  const capture = createAppScreenshot({ screenShare: broker({ status: 'refused', code: 'permission_denied', settingsUrl: 'x-apple.systempreferences:x' }), isEnabled: () => true, notify: async () => true, openSettings: (url) => opened.push(url) })
  assert.equal(await capture(), null)
  assert.deepEqual(opened, ['x-apple.systempreferences:x'])
})
