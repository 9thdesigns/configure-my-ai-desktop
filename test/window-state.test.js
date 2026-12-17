const test = require('node:test')
const assert = require('node:assert')
const Module = require('node:module')
const orig = Module._load
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'cma-window-state-'))
const big = { x: 0, y: 0, width: 2560, height: 1400 }
const electron = {
  app: { getPath: () => userData },
  screen: {
    getAllDisplays: () => [{ workArea: big }],
    getPrimaryDisplay: () => ({ workArea: big }),
    getDisplayMatching: () => ({ workArea: big }),
  },
}
Module._load = function (req, ...a) { return req === 'electron' ? electron : orig.call(this, req, ...a) }
const windowState = require('../src/window-state.js')
const { fitToWorkArea, DEFAULT_BOUNDS } = windowState
Module._load = orig

const laptop = { x: 0, y: 25, width: 1366, height: 728 }

test('default size is shrunk and centred on a small laptop', () => {
  assert.deepStrictEqual(fitToWorkArea({ ...DEFAULT_BOUNDS }, laptop), { x: 163, y: 25, width: 1040, height: 728 })
})
test('fits comfortably on a large display unchanged', () => {
  const big = { x: 0, y: 0, width: 2560, height: 1400 }
  assert.deepStrictEqual(fitToWorkArea({ x: 100, y: 100, width: 1280, height: 820 }, big), { x: 100, y: 100, width: 1280, height: 820 })
})
test('size saved on a big monitor is clamped and pulled back on screen', () => {
  assert.deepStrictEqual(fitToWorkArea({ x: 900, y: 400, width: 2400, height: 1300 }, laptop), { x: 0, y: 25, width: 1366, height: 728 })
})
test('never below the minimum size when the screen allows it', () => {
  assert.deepStrictEqual(fitToWorkArea({ x: 0, y: 25, width: 400, height: 300 }, laptop).width, 960)
})
test('a work area smaller than the minimum wins', () => {
  const tiny = { x: 0, y: 0, width: 800, height: 560 }
  const r = fitToWorkArea({ width: 1280, height: 820 }, tiny)
  assert.deepStrictEqual([r.width, r.height], [800, 560])
})

const stateFile = path.join(userData, 'window-state.json')

test('default window size matches Grok Bot desktop (1040x760)', () => {
  assert.deepStrictEqual(DEFAULT_BOUNDS, { width: 1040, height: 760 })
})

test('first run with no saved bounds opens at the Grok Bot default, centred', () => {
  fs.rmSync(stateFile, { force: true })
  const { bounds, isMaximized } = windowState.load()
  assert.deepStrictEqual(bounds, { x: 760, y: 320, width: 1040, height: 760 })
  assert.strictEqual(isMaximized, false)
})

test('an unreadable saved state falls back to the Grok Bot default', () => {
  fs.writeFileSync(stateFile, '{not json')
  assert.deepStrictEqual(windowState.load().bounds, { x: 760, y: 320, width: 1040, height: 760 })
})

test('a saved user-resized size is restored unchanged', () => {
  fs.writeFileSync(stateFile, JSON.stringify({ bounds: { x: 120, y: 80, width: 1500, height: 950 }, isMaximized: false, defaultSize: 'grok-1040x760' }))
  const { bounds } = windowState.load()
  assert.deepStrictEqual(bounds, { x: 120, y: 80, width: 1500, height: 950 })
})

test('an existing install saved before the Grok Bot default opens at 1040x760 once, keeping its position', () => {
  for (const old of [{ x: 415, y: 132, width: 1150, height: 808 }, { x: 415, y: 132, width: 1280, height: 820 }]) {
    fs.writeFileSync(stateFile, JSON.stringify({ bounds: old, isMaximized: false }))
    assert.deepStrictEqual(windowState.load().bounds, { x: 415, y: 132, width: 1040, height: 760 })
    const written = JSON.parse(fs.readFileSync(stateFile, 'utf8'))
    assert.strictEqual(written.defaultSize, 'grok-1040x760')
    assert.deepStrictEqual(windowState.load().bounds, { x: 415, y: 132, width: 1040, height: 760 })
  }
})

test('after the one-time migration a new user resize survives close and reopen', () => {
  const handlers = {}
  const win = {
    isDestroyed: () => false,
    isMaximized: () => false,
    getNormalBounds: () => ({ x: 300, y: 120, width: 1150, height: 808 }),
    on: (ev, fn) => { handlers[ev] = fn },
  }
  fs.writeFileSync(stateFile, JSON.stringify({ bounds: { x: 415, y: 132, width: 1150, height: 808 }, isMaximized: false }))
  windowState.load()
  windowState.track(win)
  handlers.close()
  assert.deepStrictEqual(windowState.load().bounds, { x: 300, y: 120, width: 1150, height: 808 })
  fs.rmSync(userData, { recursive: true, force: true })
})
