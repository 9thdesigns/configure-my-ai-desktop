// The island composer's "/" menu in a real browser (Playwright Chromium),
// with a stub where the preload bridge would be: "/" opens Skills / Bots /
// Actions, typing filters, Enter picks "Write a page" as a chip and sends
// "Write a page: <text>"; a bot writes "@slug "; Esc closes the menu and
// not the island; IME composition never opens it; with little room above
// it opens downward. Skipped where Playwright (or Chromium) is missing.
// SLASH_SHOTS=<dir> also saves screenshots.

const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const { pathToFileURL } = require('node:url')

let pw = null
try { pw = require('playwright') } catch {}

const ISLAND_URL = pathToFileURL(path.join(__dirname, '../src/island.html')).href
const SHOTS = process.env.SLASH_SHOTS || null

const MENU = {
  skills: [{ id: 'pdf_tools', key: 'pdf_tools', name: 'PDF tools', summary: 'Read and fill PDFs' }, { id: 'web_research', key: 'web_research', name: 'Web research', summary: 'Search and cite the web' }],
  bots: [{ id: '7', slug: 'social-bot', name: 'Social Bot', paused: false }, { id: '8', slug: 'ada', name: 'Ada', paused: false }],
  actions: [{ key: 'new_routine', label: 'New routine', prompt: 'Set up a new routine' }, { key: 'write_page', label: 'Write a page', prompt: 'Write a page' }, { key: 'use_computer', label: 'Use my computer', prompt: 'Use my computer' }, { key: 'connect_app', label: 'Connect an app', prompt: 'Connect an app' }],
}

function stubBridge (menu) {
  const cma = (window.__cma = { calls: [], menuCalls: 0 })
  const on = (name) => (fn) => { cma[name] = fn }
  const call = (name) => (...args) => { cma.calls.push([name, ...args]) }
  window.cmaIsland = {
    ...Object.fromEntries(['ready', 'drag', 'hover', 'activate', 'compose', 'collapse', 'openInApp', 'openApp', 'move', 'reportHitRects', 'reportHeight', 'resetSession', 'openLink', 'openAttachment', 'copy', 'attachment', 'openAction'].map((n) => [n, call(n)])),
    onView: on('view'),
    onLayout: on('layout'),
    onAvatarCss: on('css'),
    onChatCss: on('chatCss'),
    onComposer: on('composer'),
    send: async (text) => { cma.calls.push(['send', text]); return true },
    answer: async () => false,
    decide: async () => false,
    composerMenu: async () => { cma.menuCalls++; return menu },
  }
}

const MANAGER = { id: 'manager', name: 'Max', avatar_color: '#231d1b', avatar_shape: 'circle' }
const OPEN = { expanded: true, focused: true, composing: true, draggable: true, dragging: false, snapped: false, pill: { centre: 260, width: 212, height: 32, edge: 'top', wrap: false, notchWidth: 0, screenX: 900 } }
const history = (n) => Array.from({ length: n }, (_, i) => ({ id: String(i + 1), role: i % 2 ? 'assistant' : 'user', body: i % 2 ? 'Here is the plan for this week, with the launch first.' : 'What is on for this week?' }))

let browser = null
let launchError = null
test.before(async () => {
  if (!pw) return
  try { browser = await pw.chromium.launch() } catch (err) { launchError = err }
})
test.after(async () => { if (browser) await browser.close() })

const pageTest = (name, fn, { lines = 6 } = {}) => test(name, { skip: !pw && 'Playwright is not installed', timeout: 60_000 }, async (t) => {
  if (launchError) return t.skip(`Chromium did not launch: ${launchError.message}`)
  const context = await browser.newContext({ viewport: { width: 520, height: 440 }, colorScheme: 'dark', deviceScaleFactor: SHOTS ? 2 : 1 })
  const page = await context.newPage()
  await page.addInitScript(stubBridge, MENU)
  try {
    await page.goto(ISLAND_URL)
    await page.evaluate(({ layout, c }) => {
      window.__cma.view({ idle: true, mode: 'idle', bot: { id: 'manager', name: 'Max', avatar_color: '#231d1b', avatar_shape: 'circle' }, chip: { kind: 'idle', label: 'All quiet' }, badge: 0, detail: '', pending: null })
      window.__cma.composer(c)
      window.__cma.layout(layout)
    }, { layout: OPEN, c: { manager: MANAGER, history: history(lines), sent: null, awaiting: false, reply: null, error: null, fresh: false } })
    await page.waitForTimeout(500)
    await page.focus('[data-role="input"]')
    await fn(page)
  } finally {
    await context.close()
  }
})

const rows = (page) => page.$$eval('.slash-menu:not([hidden]) .slash-item .menu-label', (n) => n.map((x) => x.textContent))
const sent = (page) => page.evaluate(() => window.__cma.calls.filter((c) => c[0] === 'send').map((c) => c[1]))

pageTest('"/" opens Skills, Bots and Actions; "wri" + Enter makes the /write-a-page chip; Enter sends "Write a page: …"', async (page) => {
  await page.keyboard.type('/')
  await page.waitForSelector('.slash-menu.is-open .slash-item')
  assert.deepEqual(await page.$$eval('.slash-section', (n) => n.map((x) => x.textContent)), ['Skills', 'Bots', 'Actions'])
  assert.equal(await page.$eval('.slash-menu', (n) => n.dataset.direction), 'up', 'room above: opens upward')
  assert.equal(await page.$eval('.slash-menu', (n) => Math.round(n.getBoundingClientRect().width)), 320)
  assert.equal(await page.$eval('.slash-item', (n) => Math.round(n.getBoundingClientRect().height)), 36)
  if (SHOTS) { await page.waitForTimeout(200); await page.screenshot({ path: path.join(SHOTS, 'island-slash-menu.png') }) }
  await page.keyboard.type('wri')
  assert.deepEqual(await rows(page), ['Write a page', 'New routine'], 'fuzzy: the prefix match first')
  await page.keyboard.press('Enter')
  assert.equal(await page.$eval('.composer-chip', (n) => n.hidden), false)
  assert.equal(await page.$eval('.composer-chip-label', (n) => n.textContent), '/write-a-page')
  assert.equal(await page.inputValue('[data-role="input"]'), '')
  assert.deepEqual(await sent(page), [], 'picking did not send')
  await page.keyboard.type('about our coffee menu')
  if (SHOTS) { await page.waitForTimeout(150); await page.screenshot({ path: path.join(SHOTS, 'island-slash-chip.png') }) }
  await page.keyboard.press('Enter')
  assert.deepEqual(await sent(page), ['Write a page: about our coffee menu'])
  assert.equal(await page.$eval('.composer-chip', (n) => n.hidden), true, 'the chip goes with the message')
})

pageTest('a bot pick writes "@slug "; Backspace at the start drops a chip; Esc closes the menu, not the island', async (page) => {
  await page.keyboard.type('ask /soc')
  await page.waitForSelector('.slash-menu.is-open .slash-item')
  await page.keyboard.press('Tab')
  assert.equal(await page.inputValue('[data-role="input"]'), 'ask @social-bot ')
  await page.fill('[data-role="input"]', '')
  await page.keyboard.type('/pdf')
  await page.keyboard.press('Enter')
  assert.equal(await page.$eval('.composer-chip-label', (n) => n.textContent), '/pdf-tools')
  await page.keyboard.press('Backspace')
  assert.equal(await page.$eval('.composer-chip', (n) => n.hidden), true)
  await page.keyboard.type('/')
  await page.waitForSelector('.slash-menu.is-open')
  await page.keyboard.press('Escape')
  await page.waitForTimeout(150)
  assert.equal(await page.$eval('.slash-menu', (n) => n.hidden), true)
  assert.deepEqual(await page.evaluate(() => window.__cma.calls.filter((c) => c[0] === 'collapse')), [], 'the island stayed open')
  assert.equal(await page.evaluate(() => window.__cma.menuCalls), 1, 'the lists were asked for once')
})

pageTest('IME composition never opens the menu', async (page) => {
  await page.evaluate(() => {
    const input = document.querySelector('[data-role="input"]')
    input.dispatchEvent(new CompositionEvent('compositionstart'))
    input.value = '/'
    input.setSelectionRange(1, 1)
    input.dispatchEvent(new InputEvent('input', { isComposing: true, bubbles: true }))
  })
  await page.waitForTimeout(150)
  assert.equal(await page.$eval('.slash-menu', (n) => n.hidden), true)
})

pageTest('with less than 200px above the field it opens downward', async (page) => {
  await page.keyboard.type('/')
  await page.waitForSelector('.slash-menu.is-open .slash-item')
  assert.equal(await page.$eval('.slash-menu', (n) => n.dataset.direction), 'down')
  const [menu, pill] = await page.evaluate(() => [document.querySelector('.slash-menu').getBoundingClientRect().top, document.querySelector('.composer-pill').getBoundingClientRect().bottom])
  assert.ok(menu > pill, 'below the field')
  if (SHOTS) { await page.waitForTimeout(200); await page.screenshot({ path: path.join(SHOTS, 'island-slash-menu-down.png') }) }
}, { lines: 0 })
