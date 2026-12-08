// The turn in flight on both chat surfaces (Playwright Chromium, stubbed
// preload bridges): under the iOS typing bubble, the steps in order (done /
// in progress / not started) and the model as a small caption; hostile
// labels are text; caps hold; without `working` the thread is as before.
// Reduced motion: the active step's dot holds still. Skipped where
// Playwright (or its Chromium) is not installed.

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

const stepsOf = (page, root) => page.evaluate((root) => {
  const box = document.querySelector(root)
  return {
    steps: [...box.querySelectorAll('.working-step')].map((li) => [li.className.replace('working-step ', ''), li.querySelector('.working-step-label').textContent, li.getAttribute('aria-label')]),
    model: box.querySelector('.working-model')?.textContent ?? null,
    modelLabel: box.querySelector('.working-model')?.getAttribute('aria-label') ?? null,
    injected: box.querySelectorAll('img, b, script').length,
    pwned: window.__pwned === 1,
  }
}, root)

pageTest('dock: working shows the typing bubble, then the steps in order and the model caption; markup stays text', async (page) => {
  await openWidget(page)
  await widgetConvo(page, { working: WORKING, running_work: [{ id: '1', title: 'Q3 report' }] })
  assert.deepEqual(await tailClasses(page), ['time-sep', 'message is-user is-group-start is-group-end', 'delivery is-delivered', 'typing', 'working-steps', 'delivery is-working'])
  const s = await stepsOf(page, '.working-steps')
  assert.deepEqual(s.steps, [
    ['is-done', 'Read the brief', 'Read the brief, done'],
    ['is-active', HOSTILE, `${HOSTILE}, in progress`],
    ['is-pending', 'Draft the plan', 'Draft the plan, not started'],
  ])
  assert.equal(s.model, 'Model One')
  assert.equal(s.modelLabel, 'Model: Model One')
  assert.equal(s.injected, 0, 'no element made from a label')
  assert.equal(s.pwned, false)
  assert.equal(await page.locator('.typing').getAttribute('aria-label'), 'Typing', 'the bubble keeps its label')
  assert.equal(await page.locator('.working-step.is-active').getAttribute('aria-current'), 'step')
  assert.equal(await page.locator('.working-step.is-active .working-step-dot').evaluate((n) => getComputedStyle(n).animationName), 'working-step-pulse')
  // The same working again: the row is not rebuilt.
  await page.evaluate(() => { window.__row = document.querySelector('.working-steps .working-step') })
  await widgetConvo(page, { working: WORKING, running_work: [{ id: '1', title: 'Q3 report' }] })
  assert.equal(await page.evaluate(() => window.__row === document.querySelector('.working-steps .working-step')), true)
  // The turn ends (working null): the steps go, and so do the dots.
  await widgetConvo(page, { working: null })
  assert.deepEqual(await tailClasses(page), ['time-sep', 'message is-user is-group-start is-group-end', 'delivery is-delivered'])
})

pageTest('dock: a bot thinking (the server\'s live line, no steps) shows "Thinking" in progress and the model', async (page) => {
  await openWidget(page)
  await widgetConvo(page, { working: { label: 'Thinking', started_at: '2026-12-08T17:02:11Z', model: 'Model One', steps: [] } })
  const s = await stepsOf(page, '.working-steps')
  assert.deepEqual(s.steps, [['is-active', 'Thinking', 'Thinking, in progress']])
  assert.equal(s.model, 'Model One')
})

pageTest('dock: without working, today\'s thread — dots and "Working on …" only', async (page) => {
  await openWidget(page)
  await page.evaluate((bot) => window.__cma.state({ bots: [{ ...bot, mood: 'working' }], candidates: [], focused_bot_id: null, workspace: null }), BOT)
  await widgetConvo(page, { running_work: [{ id: '1', title: 'Q3 report' }] })
  assert.deepEqual(await tailClasses(page), ['time-sep', 'message is-user is-group-start is-group-end', 'delivery is-delivered', 'typing', 'delivery is-working'])
  assert.equal(await page.locator('.working-steps').count(), 0)
})

pageTest('dock: caps — the newest 8 steps, labels and the model cut short, one line each', async (page) => {
  await openWidget(page)
  await widgetConvo(page, { working: MANY })
  const s = await stepsOf(page, '.working-steps')
  assert.equal(s.steps.length, 8)
  assert.equal(s.steps[0][1].trim(), 'Step 5')
  assert.ok(s.steps[7][1].length <= 120 && s.steps[7][1].endsWith('…'))
  assert.equal(s.model.length, 60)
  const h = await page.locator('.working-step').first().evaluate((n) => n.getBoundingClientRect().height)
  assert.ok(h <= 18, `one line (${h})`)
})

pageTest('island: under the dots, the newest 4 steps and the model; markup stays text', async (page) => {
  await openIsland(page, { working: WORKING })
  const kids = await page.evaluate(() => [...document.querySelector('[data-role="lines"]').children].map((n) => n.className.replace(/ is-group-(start|end)/g, '')))
  assert.deepEqual(kids, ['compose-line is-sent', 'compose-typing', 'compose-steps'])
  const s = await stepsOf(page, '.compose-steps')
  assert.deepEqual(s.steps.map((x) => x.slice(0, 2)), [['is-done', 'Read the brief'], ['is-active', HOSTILE], ['is-pending', 'Draft the plan']])
  assert.equal(s.model, 'Model One')
  assert.equal(s.injected, 0)
  assert.equal(s.pwned, false)
  assert.equal(await page.locator('.compose-typing').getAttribute('aria-label'), 'The Manager is replying')
  await page.evaluate((m) => window.__cma.composer({ manager: m, history: [], sent: { body: 'Plan my week' }, awaiting: true, reply: null, error: null, fresh: false, working: { steps: Array.from({ length: 12 }, (_, i) => ({ label: `Step ${i + 1}`, state: 'done' })) } }), MANAGER)
  const capped = await stepsOf(page, '.compose-steps')
  assert.deepEqual(capped.steps.map((x) => x[1]), ['Step 9', 'Step 10', 'Step 11', 'Step 12'])
  assert.equal(capped.model, null)
  // The reply lands: dots and steps both give way to it.
  await page.evaluate((m) => window.__cma.composer({ manager: m, history: [], sent: { body: 'Plan my week' }, awaiting: false, reply: { id: 'r', body: 'Done.', streaming: true }, error: null, fresh: false, working: null }), MANAGER)
  assert.equal(await page.locator('.compose-steps').count(), 0)
})

pageTest('island: without working, only the dots, as today', async (page) => {
  await openIsland(page, {})
  const kids = await page.evaluate(() => [...document.querySelector('[data-role="lines"]').children].map((n) => n.className.replace(/ is-group-(start|end)/g, '')))
  assert.deepEqual(kids, ['compose-line is-sent', 'compose-typing'])
})

pageTest('reduced motion: the active step\'s dot holds still on both', async (page) => {
  await openIsland(page, { working: WORKING })
  assert.equal(await page.locator('.compose-steps .working-step.is-active .working-step-dot').evaluate((n) => getComputedStyle(n).animationName), 'none')
  await openWidget(page)
  await widgetConvo(page, { working: WORKING })
  assert.equal(await page.locator('.working-steps .working-step.is-active .working-step-dot').evaluate((n) => getComputedStyle(n).animationName), 'none')
}, { reducedMotion: 'reduce' })
