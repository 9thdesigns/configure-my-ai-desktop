// Files into the island (Grok parity P10), the web's one way in
// (configure-my-ai lib/file_drop.js): the paste naming, and in a real
// browser (Playwright Chromium, stub bridge) the one "Drop to attach"
// overlay over the whole island (depth-counted), a drop staging the files,
// a drop on the pill opening the composer first, a pasted screenshot named
// "pasted-<time>.png" while plain text pastes as text, and the 56px chip.
// The page tests are skipped where Playwright (or Chromium) is missing.
// DROP_SHOTS=<dir> also saves screenshots.

const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const A = require('../src/chat-attachments')

let pw = null
try { pw = require('playwright') } catch {}

const ISLAND_URL = pathToFileURL(path.join(__dirname, '../src/island.html')).href
const SHOTS = process.env.DROP_SHOTS || null

test('a pasted screenshot is named like the web: pasted-<time>.<ext>; text items are not files', () => {
  assert.equal(A.pastedName('image/png', new Date('2026-12-14T09:50:11.123Z')), 'pasted-2026-12-14T09-50-11.png')
  assert.equal(A.pastedName('image/jpeg', new Date('2026-12-14T09:50:11Z')), 'pasted-2026-12-14T09-50-11.jpeg')
  const file = { name: '' }
  const items = [{ kind: 'string', getAsFile: () => null }, { kind: 'file', getAsFile: () => file }]
  assert.deepEqual(A.pastedFiles({ items }), [file])
  assert.deepEqual(A.pastedFiles({ items: [{ kind: 'string', getAsFile: () => null }] }), [])
})

function stubBridge () {
  const cma = (window.__cma = { calls: [], staged: [] })
  const on = (name) => (fn) => { cma[name] = fn }
  const call = (name) => (...args) => { cma.calls.push([name, ...args]) }
  window.cmaIsland = {
    ...Object.fromEntries(['ready', 'drag', 'hover', 'activate', 'compose', 'collapse', 'openInApp', 'openApp', 'move', 'reportHitRects', 'reportHeight', 'resetSession', 'openLink', 'openAttachment', 'copy', 'attachment', 'openAction'].map((n) => [n, call(n)])),
    onView: on('view'),
    onLayout: on('layout'),
    onAvatarCss: on('css'),
    onChatCss: on('chatCss'),
    onComposer: on('composer'),
    send: async () => true,
    answer: async () => false,
    decide: async () => false,
    stageFiles: async (files) => { cma.staged.push(files.map((f) => [f.name, f.type, f.data ? f.data.length : null])); return true },
  }
  // A DataTransfer with one PNG, for synthetic drag events.
  cma.files = () => {
    const dt = new DataTransfer()
    const png = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='), (c) => c.charCodeAt(0))
    dt.items.add(new File([png], 'chart.png', { type: 'image/png' }))
    return dt
  }
  cma.fire = (type, selector) => {
    const target = document.querySelector(selector)
    target.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: cma.dt || (cma.dt = cma.files()) }))
  }
}

const MANAGER = { id: 'manager', name: 'Max', avatar_color: '#231d1b', avatar_shape: 'circle' }
const PILL = { centre: 260, width: 212, height: 32, edge: 'top', wrap: false, notchWidth: 0, screenX: 900 }
const CLOSED = { expanded: false, focused: false, composing: false, draggable: true, dragging: false, snapped: false, pill: PILL }
const OPEN = { ...CLOSED, expanded: true, focused: true, composing: true }
const COMPOSER = { manager: MANAGER, history: [{ id: '1', role: 'user', body: 'Here is the chart from this morning.' }, { id: '2', role: 'assistant', body: 'Got it — send the second one too.' }], sent: null, awaiting: false, reply: null, error: null, fresh: false }

let browser = null
let launchError = null
test.before(async () => {
  if (!pw) return
  try { browser = await pw.chromium.launch() } catch (err) { launchError = err }
})
test.after(async () => { if (browser) await browser.close() })

const pageTest = (name, fn, { layout = OPEN } = {}) => test(name, { skip: !pw && 'Playwright is not installed', timeout: 60_000 }, async (t) => {
  if (launchError) return t.skip(`Chromium did not launch: ${launchError.message}`)
  const context = await browser.newContext({ viewport: { width: 520, height: 440 }, colorScheme: 'dark', deviceScaleFactor: SHOTS ? 2 : 1 })
  const page = await context.newPage()
  await page.addInitScript(stubBridge)
  try {
    await page.goto(ISLAND_URL)
    await page.evaluate(({ layout, c }) => {
      window.__cma.view({ idle: true, mode: 'idle', bot: { id: 'manager', name: 'Max', avatar_color: '#231d1b', avatar_shape: 'circle' }, chip: { kind: 'idle', label: 'All quiet' }, badge: 0, detail: '', pending: null })
      window.__cma.composer(c)
      window.__cma.layout(layout)
    }, { layout, c: COMPOSER })
    await page.waitForTimeout(500)
    await fn(page)
  } finally {
    await context.close()
  }
})

const overlayOn = (page) => page.$eval('.file-drop-overlay', (n) => n.classList.contains('is-on'))
const staged = (page) => page.evaluate(() => window.__cma.staged)

pageTest('files dragged over the island: one "Drop to attach" overlay, steady across children; a drop stages them', async (page) => {
  await page.evaluate(() => { window.__cma.fire('dragenter', '#island'); window.__cma.fire('dragenter', '.compose-line') })
  assert.equal(await overlayOn(page), true)
  assert.equal(await page.$eval('.file-drop-overlay__label', (n) => n.textContent), 'Drop to attach')
  await page.evaluate(() => window.__cma.fire('dragleave', '.compose-line'))
  assert.equal(await overlayOn(page), true, 'leaving a child does not turn it off')
  if (SHOTS) { await page.waitForTimeout(200); await page.screenshot({ path: path.join(SHOTS, 'island-drop-overlay.png') }) }
  await page.evaluate(() => window.__cma.fire('drop', '.compose-lines'))
  assert.equal(await overlayOn(page), false)
  await page.waitForFunction(() => window.__cma.staged.length === 1)
  assert.deepEqual((await staged(page))[0].map((f) => f.slice(0, 2)), [['chart.png', 'image/png']])
})

pageTest('dropped on the pill: the composer opens, then takes the files', async (page) => {
  await page.evaluate(() => { window.__cma.fire('dragenter', '#island'); window.__cma.fire('drop', '#island') })
  await page.waitForFunction(() => window.__cma.calls.some((c) => c[0] === 'compose'))
  assert.deepEqual(await staged(page), [], 'nothing staged while closed')
  await page.evaluate((layout) => window.__cma.layout(layout), OPEN)
  await page.waitForFunction(() => window.__cma.staged.length === 1)
  assert.equal((await staged(page))[0][0][0], 'chart.png')
}, { layout: CLOSED })

pageTest('paste: a screenshot is staged as pasted-<time>.png; plain text stays text', async (page) => {
  await page.focus('[data-role="input"]')
  await page.evaluate(() => {
    const input = document.querySelector('[data-role="input"]')
    const dt = new DataTransfer()
    dt.items.add(new File([new Uint8Array([137, 80, 78, 71])], '', { type: 'image/png' }))
    input.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }))
    const text = new DataTransfer()
    text.setData('text/plain', 'just words')
    window.__cma.textPasteKept = input.dispatchEvent(new ClipboardEvent('paste', { clipboardData: text, bubbles: true, cancelable: true }))
  })
  await page.waitForFunction(() => window.__cma.staged.length === 1)
  assert.match((await staged(page))[0][0][0], /^pasted-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d\.png$/)
  assert.equal(await page.evaluate(() => window.__cma.textPasteKept), true, 'a text paste is not cancelled')
})

pageTest('a staged file is the 56px chip with a 40px thumbnail, name, size and ×', async (page) => {
  const preview = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
  await page.evaluate(({ c, preview }) => window.__cma.composer({ ...c, attachments: { files: [{ id: 'f1', name: 'chart.png', size: 48213, mime: 'image/png', preview }, { id: 'f2', name: 'Q4 plan.pdf', size: 1_250_000, mime: 'application/pdf' }], refusals: [] } }), { c: COMPOSER, preview })
  await page.waitForSelector('.tray-item')
  const chips = await page.$$eval('.tray-item', (n) => n.map((x) => ({ h: Math.round(x.getBoundingClientRect().height), thumb: Math.round((x.querySelector('.tray-thumb, .att-icon') || x).getBoundingClientRect().width), text: x.textContent })))
  assert.deepEqual(chips.map((c) => [c.h, c.thumb]), [[56, 40], [56, 40]])
  assert.match(chips[0].text, /chart\.png/)
  assert.match(chips[1].text, /Q4 plan\.pdf/)
  if (SHOTS) { await page.waitForTimeout(200); await page.screenshot({ path: path.join(SHOTS, 'island-drop-chips.png') }) }
})
