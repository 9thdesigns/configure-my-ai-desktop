// The turn in flight on both chat surfaces (Playwright Chromium, stubbed
// preload bridges): Grok Bot's working row — the bot's face (28px), ONE
// status line (the current step only, 15/22, cut short, shimmering), the
// elapsed clock after 10s and the model as a tertiary caption — with the
// typing bubble directly under it. A new step re-keys the line; the same
// one writes nothing. Hostile labels are text. Reduced motion: no shimmer.
// Skipped where Playwright (or its Chromium) is not installed.

const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const { EXPANDED_WIDTH } = require('../src/widget-window')

let pw = null
try { pw = require('playwright') } catch {}

const WIDGET_URL = pathToFileURL(path.join(__dirname, '../src/widget.html')).href
const ISLAND_URL = pathToFileURL(path.join(__dirname, '../src/island.html')).href

function widgetBridge () {
  const cma = (window.__cma = { calls: [] })
  const on = (name) => (fn) => { cma[name] = fn }
  const call = (name) => (...args) => { cma.calls.push([name, ...args]) }
  window.cmaWidget = {
    ...Object.fromEntries(['ready', 'drag', 'open', 'collapse', 'contextMenu', 'picker', 'workspaceMenu', 'pin', 'openInApp', 'shelf', 'openThread'].map((n) => [n, call(n)])),
    onState: on('state'), onLayout: on('layout'), onConversation: on('conversation'), onAvatarCss: on('css'), onChatCss: on('chatCss'), onArrival: on('arrival'),
    reportHitRects () {}, sendMessage: async () => null, answer: async () => null, decide: async () => null,
  }
}
function islandBridge () {
  const cma = (window.__cma = { calls: [] })
  const on = (name) => (fn) => { cma[name] = fn }
  const call = (name) => (...args) => { cma.calls.push([name, ...args]) }
  window.cmaIsland = {
    ...Object.fromEntries(['ready', 'drag', 'hover', 'activate', 'compose', 'collapse', 'openInApp', 'openApp', 'move', 'reportHitRects', 'reportHeight', 'resetSession'].map((n) => [n, call(n)])),
    onView: on('view'), onLayout: on('layout'), onAvatarCss: on('css'), onChatCss: on('chatCss'), onComposer: on('composer'),
    send: async () => true, answer: async () => false, decide: async () => false,
  }
}

const BOT = { id: 'bot-1', name: 'Ada', avatar_color: '#6e56cf', avatar_shape: 'circle', mood: 'idle', waiting: null, needs_count: 0, label: 'Idle', paused: false, isManager: false }
const MANAGER = { id: 'manager', name: 'Max', avatar_color: '#231d1b', avatar_shape: 'circle' }
const HOSTILE = '<img src=x onerror="window.__pwned=1"><b>bold</b>'
const WORKING = { steps: [{ label: 'Read the brief', state: 'done' }, { label: HOSTILE, state: 'active' }, { label: 'Draft the plan', state: 'pending' }], model: 'Model One' }
const MANY = { steps: Array.from({ length: 12 }, (_, i) => ({ label: `Step ${i + 1} ${'x'.repeat(i === 11 ? 300 : 0)}`, state: i < 10 ? 'done' : 'active' })), model: 'm'.repeat(200) }

let browser = null
let launchError = null
test.before(async () => {
  if (!pw) return
  try { browser = await pw.chromium.launch() } catch (err) { launchError = err }
})
test.after(async () => { if (browser) await browser.close() })

const pageTest = (name, fn, { reducedMotion = 'no-preference' } = {}) => test(name, { skip: !pw && 'Playwright is not installed', timeout: 60_000 }, async (t) => {
  if (launchError) return t.skip(`Chromium did not launch: ${launchError.message}`)
  const context = await browser.newContext({ viewport: { width: EXPANDED_WIDTH, height: 640 }, reducedMotion })
  const page = await context.newPage()
  try { await fn(page) } finally { await context.close() }
})

async function openWidget (page) {
  await page.addInitScript(widgetBridge)
  await page.goto(WIDGET_URL)
  await page.evaluate((bot) => {
    window.__cma.state({ bots: [bot], candidates: [], focused_bot_id: null, workspace: null })
    window.__cma.layout({ expanded: true, mode: 'chat', botId: 'bot-1', dockTop: 0, popoverTop: 0, popoverHeight: 520, side: 'right', draggable: true })
  }, BOT)
}
const widgetConvo = (page, extra = {}) => page.evaluate((extra) => window.__cma.conversation({ bot_id: 'bot-1', history: true, pending: null, messages: [{ id: 'a', role: 'user', body: 'Plan my week', created_at: new Date().toISOString() }], ...extra }), extra)
const tailClasses = (page) => page.evaluate(() => [...document.querySelector('[data-role="messages"]').children].map((n) => n.className))

async function openIsland (page, composer) {
  await page.addInitScript(islandBridge)
  await page.goto(ISLAND_URL)
  await page.evaluate(({ composer, manager }) => {
    window.__cma.view({ idle: true, mode: 'idle', bot: manager, chip: { kind: 'idle', label: '' }, badge: 0, detail: '', pending: null })
    window.__cma.composer({ manager, history: [], sent: { body: 'Plan my week' }, awaiting: true, reply: null, error: null, fresh: false, ...composer })
    window.__cma.layout({ expanded: true, focused: true, composing: true, draggable: true, dragging: false, snapped: false, pill: { centre: 260, width: 212, height: 32, edge: 'top', wrap: false, notchWidth: 0, screenX: 900 } })
  }, { composer, manager: MANAGER })
}

const rowOf = (page, root) => page.evaluate((root) => {
  const row = document.querySelector(root)
  // Layout sizes (offset*), not the boxes mid-entrance (scale .92 / .6 -> 1).
  const r = { height: row.offsetHeight }
  const faceEl = row.querySelector('.avatar')
  const face = { width: faceEl.offsetWidth, height: faceEl.offsetHeight }
  const line = row.querySelector('.working-line')
  return {
    lines: row.querySelectorAll('.working-line').length,
    line: line.textContent,
    lineFont: [getComputedStyle(line).fontSize, getComputedStyle(line).lineHeight, getComputedStyle(line).whiteSpace, getComputedStyle(line).textOverflow],
    height: Math.round(r.height),
    face: [Math.round(face.width), Math.round(face.height)],
    background: getComputedStyle(row).backgroundColor,
    elapsedHidden: row.querySelector('.working-elapsed').hidden,
    model: row.querySelector('.working-model')?.textContent ?? null,
    modelLabel: row.querySelector('.working-model')?.getAttribute('aria-label') ?? null,
    steps: row.querySelectorAll('.working-step').length,
    injected: row.querySelectorAll('img, b, script').length,
    pwned: window.__pwned === 1,
  }
}, root)

pageTest('dock: the working row (face, ONE line — the current step — and the model), the typing bubble under it; markup stays text', async (page) => {
  await openWidget(page)
  await widgetConvo(page, { working: WORKING, running_work: [{ id: '1', title: 'Q3 report' }] })
  assert.deepEqual(await tailClasses(page), ['time-sep', 'message is-user is-group-start is-group-end', 'delivery is-delivered', 'working-row', 'typing', 'delivery is-working'])
  const s = await rowOf(page, '.working-row')
  assert.equal(s.lines, 1, 'one status line')
  assert.equal(s.steps, 0, 'no step list')
  assert.equal(s.line, HOSTILE, 'the step in progress, as text')
  assert.deepEqual(s.lineFont, ['15px', '22px', 'nowrap', 'ellipsis'])
  assert.equal(s.height, 36)
  assert.deepEqual(s.face, [28, 28])
  assert.equal(s.background, 'rgba(0, 0, 0, 0)', 'no bubble around the row')
  assert.equal(s.elapsedHidden, true, 'no clock before 10s')
  assert.equal(s.model, 'Model One')
  assert.equal(s.modelLabel, 'Model: Model One')
  assert.equal(s.injected, 0, 'no element made from a label')
  assert.equal(s.pwned, false)
  assert.equal(await page.locator('.typing').getAttribute('aria-label'), 'Typing', 'the bubble keeps its label')
  assert.deepEqual(await page.locator('.working-line').evaluate((n) => getComputedStyle(n).animationName.split(', ')), ['working-line-in', 'working-shimmer'])
  // Directly under the row, at the reply column's edge.
  const [row, dots] = await Promise.all(['.working-row', '.typing'].map((sel) => page.locator(sel).evaluate((n) => ({ top: n.offsetTop, bottom: n.offsetTop + n.offsetHeight, left: n.offsetLeft }))))
  assert.equal(dots.top - row.bottom, 4)
  assert.equal(dots.left, row.left)
  // The same working again: nothing is rewritten.
  await page.evaluate(() => { window.__line = document.querySelector('.working-line') })
  await widgetConvo(page, { working: WORKING, running_work: [{ id: '1', title: 'Q3 report' }] })
  assert.equal(await page.evaluate(() => window.__line === document.querySelector('.working-line')), true)
  // A new step: the line is re-keyed (a new node rises in), the row stays.
  await page.evaluate(() => { window.__row = document.querySelector('.working-row') })
  await widgetConvo(page, { working: { steps: [{ label: 'Read the brief', state: 'done' }, { label: 'Searching the web', state: 'active' }] }, running_work: [{ id: '1', title: 'Q3 report' }] })
  assert.equal(await page.evaluate(() => window.__line === document.querySelector('.working-line')), false)
  assert.equal(await page.evaluate(() => window.__row === document.querySelector('.working-row')), true)
  assert.equal((await rowOf(page, '.working-row')).line, 'Searching the web')
  assert.equal((await rowOf(page, '.working-row')).model, null, 'no model: no caption')
  // The turn ends (working null): the row goes, and so do the dots.
  await widgetConvo(page, { working: null })
  assert.deepEqual(await tailClasses(page), ['time-sep', 'message is-user is-group-start is-group-end', 'delivery is-delivered'])
})

pageTest('dock: a bot thinking (the server\'s live line, no steps) reads "Thinking"; the clock shows after 10s', async (page) => {
  await page.clock.install()
  await openWidget(page)
  await widgetConvo(page, { working: { label: 'Thinking', started_at: '2026-12-08T17:02:11Z', model: 'Model One', steps: [] } })
  const s = await rowOf(page, '.working-row')
  assert.equal(s.line, 'Thinking')
  assert.equal(s.model, 'Model One')
  assert.equal(s.elapsedHidden, true)
  await page.clock.runFor(12_000)
  const clock = await page.locator('.working-elapsed').evaluate((n) => [n.hidden, n.textContent, getComputedStyle(n).fontVariantNumeric])
  assert.deepEqual(clock, [false, '12s', 'tabular-nums'])
})

pageTest('dock: without working, a working bot still gets the row ("Thinking") over the dots, then "Working on …"', async (page) => {
  await openWidget(page)
  await page.evaluate((bot) => window.__cma.state({ bots: [{ ...bot, mood: 'working' }], candidates: [], focused_bot_id: null, workspace: null }), BOT)
  await widgetConvo(page, { running_work: [{ id: '1', title: 'Q3 report' }] })
  assert.deepEqual(await tailClasses(page), ['time-sep', 'message is-user is-group-start is-group-end', 'delivery is-delivered', 'working-row', 'typing', 'delivery is-working'])
  assert.equal((await rowOf(page, '.working-row')).line, 'Thinking')
})

pageTest('dock: a long step stays on one line, cut short', async (page) => {
  await openWidget(page)
  await widgetConvo(page, { working: MANY })
  const s = await rowOf(page, '.working-row')
  assert.ok(s.line.startsWith('Step 12') && s.line.length <= 60)
  assert.equal(s.height, 36)
  assert.ok(s.model.length <= 60)
})

pageTest('island: the working row (the Manager\'s face, ONE line, the model) over the dots; markup stays text', async (page) => {
  await openIsland(page, { working: WORKING })
  const kids = await page.evaluate(() => [...document.querySelector('[data-role="lines"]').children].map((n) => n.className.replace(/ is-group-(start|end)/g, '')))
  assert.deepEqual(kids, ['compose-line is-sent', 'compose-work', 'compose-typing'])
  const s = await rowOf(page, '.compose-work')
  assert.equal(s.lines, 1)
  assert.equal(s.steps, 0)
  assert.equal(s.line, HOSTILE)
  assert.equal(s.height, 36)
  assert.deepEqual(s.face, [28, 28])
  assert.equal(s.model, 'Model One')
  assert.equal(s.injected, 0)
  assert.equal(s.pwned, false)
  assert.equal(await page.locator('.compose-typing').getAttribute('aria-label'), 'The Manager is replying')
  // A push with the same step keeps the row, the line and the dots.
  await page.evaluate(() => { window.__line = document.querySelector('.compose-work .working-line'); window.__dots = document.querySelector('.compose-typing') })
  await page.evaluate((m) => window.__cma.composer({ manager: m, history: [], sent: { body: 'Plan my week' }, awaiting: true, reply: null, error: null, fresh: false, working: { steps: [{ label: 'Read the brief', state: 'done' }, { label: '<img src=x onerror="window.__pwned=1"><b>bold</b>', state: 'active' }], model: 'Model One' } }), MANAGER)
  assert.equal(await page.evaluate(() => window.__line === document.querySelector('.compose-work .working-line') && window.__dots === document.querySelector('.compose-typing')), true)
  // A new step: re-keyed.
  await page.evaluate((m) => window.__cma.composer({ manager: m, history: [], sent: { body: 'Plan my week' }, awaiting: true, reply: null, error: null, fresh: false, working: { steps: Array.from({ length: 12 }, (_, i) => ({ label: `Step ${i + 1}`, state: 'done' })) } }), MANAGER)
  assert.equal(await page.evaluate(() => window.__line === document.querySelector('.compose-work .working-line')), false)
  const later = await rowOf(page, '.compose-work')
  assert.equal(later.line, 'Step 12', 'the latest step only')
  assert.equal(later.model, null)
  // The reply lands: the row and the dots both give way to it.
  await page.evaluate((m) => window.__cma.composer({ manager: m, history: [], sent: { body: 'Plan my week' }, awaiting: false, reply: { id: 'r', body: 'Done.', streaming: true }, error: null, fresh: false, working: null }), MANAGER)
  assert.equal(await page.locator('.compose-work').count(), 0)
  assert.equal(await page.locator('.compose-typing').count(), 0)
})

pageTest('island: without working, the row reads "Thinking" over the dots', async (page) => {
  await openIsland(page, {})
  const kids = await page.evaluate(() => [...document.querySelector('[data-role="lines"]').children].map((n) => n.className.replace(/ is-group-(start|end)/g, '')))
  assert.deepEqual(kids, ['compose-line is-sent', 'compose-work', 'compose-typing'])
  assert.equal((await rowOf(page, '.compose-work')).line, 'Thinking')
})

pageTest('reduced motion: the status line does not shimmer, on both', async (page) => {
  await openIsland(page, { working: WORKING })
  assert.equal(await page.locator('.compose-work .working-line').evaluate((n) => getComputedStyle(n).animationName), 'none')
  await openWidget(page)
  await widgetConvo(page, { working: WORKING })
  assert.equal(await page.locator('.working-row .working-line').evaluate((n) => getComputedStyle(n).animationName), 'none')
}, { reducedMotion: 'reduce' })
