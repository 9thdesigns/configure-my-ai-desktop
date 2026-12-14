// Grok parity P6 on the island: "Stop reply" and "Stop all work".
//   * main asks POST /desktop/widget/bots/:id/stop and, per stoppable
//     running_work item, .../pieces/:piece_id/stop (widget-feed.js);
//   * the conversation keeps `stoppable` (widget-chat.js) and the composer
//     view carries the count only (island-composer.js);
//   * in a real browser (Playwright Chromium, stub bridge): Send becomes
//     the square "Stop reply" (Esc) while a reply is on its way, Esc in the
//     field stops it and leaves the island open, and "Stop all work" asks
//     "Stop 3 running tasks?" before it stops anything.
// STOP_SHOTS=<dir> also saves screenshots.

const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const { createWidgetFeed } = require('../src/widget-feed')
const chat = require('../src/widget-chat')
const composer = require('../src/island-composer')

let pw = null
try { pw = require('playwright') } catch {}
const ISLAND_URL = pathToFileURL(path.join(__dirname, '../src/island.html')).href
const SHOTS = process.env.STOP_SHOTS || null

const store = { apply: () => true, clear () {}, get: () => null, pageIsFresh: () => false, update () {} }

test('main stops the reply, and each running item, on the widget API', async () => {
  const calls = []
  const feed = createWidgetFeed({ store, request: async (req) => { calls.push(req); return req.method === 'GET' ? { status: 200, json: {} } : { status: 200, json: { bot_id: 'manager', history: true, messages: [], running_work: [] } } } })
  const r = await feed.stopReply('manager', { conversationId: 't-1' })
  assert.ok(r.conversation)
  await feed.stopWork('manager', 'p-9', { conversationId: 't-1' })
  const posts = calls.filter((c) => c.method === 'POST').map((c) => [c.path, c.body])
  assert.deepEqual(posts, [['/desktop/widget/bots/manager/stop', { conversation_id: 't-1' }], ['/desktop/widget/bots/manager/pieces/p-9/stop', { conversation_id: 't-1' }]])
  assert.equal(await feed.stopWork('manager', '../x'), null, 'a bad id is never sent')
})

test('running_work keeps `stoppable`; the island view carries only the count', () => {
  const conversation = chat.conversationFrom({ bot_id: 'manager', history: true, messages: [], running_work: [{ id: 'p1', title: 'Research', stoppable: true }, { id: 'r1', title: 'Replying to your message', stoppable: false }, { id: 'p2', title: 'Draft', stoppable: true }] }, 'manager')
  assert.deepEqual(conversation.running_work.map((w) => [w.id, w.stoppable === true]), [['p1', true], ['r1', false], ['p2', true]])
  assert.deepEqual(composer.stoppableWork(conversation).map((w) => w.id), ['p1', 'p2'])
  const view = composer.composerView({ conversation })
  assert.equal(view.stoppable, 2)
  assert.equal(JSON.stringify(view).includes('p1'), false, 'no ids reach the page')
})

function stubBridge () {
  const cma = (window.__cma = { calls: [] })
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
    stopReply: async () => { cma.calls.push(['stopReply']); return true },
    stopAll: async () => { cma.calls.push(['stopAll']); return { ok: true, stopped: 3 } },
  }
}

const MANAGER = { id: 'manager', name: 'Max', avatar_color: '#231d1b', avatar_shape: 'circle' }
const OPEN = { expanded: true, focused: true, composing: true, draggable: true, dragging: false, snapped: false, pill: { centre: 260, width: 212, height: 32, edge: 'top', wrap: false, notchWidth: 0, screenX: 900 } }
const RUNNING = { manager: MANAGER, history: [{ id: '1', role: 'user', body: 'Plan the launch and draft the posts.' }], sent: { body: 'And research three competitors.' }, awaiting: false, reply: { id: 'r1', body: 'On it — I have handed the research to Ada and', streaming: true }, error: null, fresh: false, stoppable: 3 }

let browser = null
let launchError = null
test.before(async () => {
  if (!pw) return
  try { browser = await pw.chromium.launch() } catch (err) { launchError = err }
})
test.after(async () => { if (browser) await browser.close() })

const pageTest = (name, fn) => test(name, { skip: !pw && 'Playwright is not installed', timeout: 60_000 }, async (t) => {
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
    }, { layout: OPEN, c: RUNNING })
    await page.waitForTimeout(500)
    await fn(page)
  } finally {
    await context.close()
  }
})

const calls = (page, name) => page.evaluate((n) => window.__cma.calls.filter((c) => c[0] === n).length, name)

pageTest('a reply being written: Send is the square "Stop reply (Esc)"; Esc in the field stops it and the island stays', async (page) => {
  const send = await page.$eval('[data-role="send"]', (b) => ({ label: b.getAttribute('aria-label'), title: b.title, disabled: b.disabled, stop: b.classList.contains('is-stop'), w: Math.round(b.getBoundingClientRect().width), square: Boolean(b.querySelector('rect')) }))
  assert.deepEqual(send, { label: 'Stop reply', title: 'Stop reply (Esc)', disabled: false, stop: true, w: 36, square: true })
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'island-stop-reply.png') })
  await page.focus('[data-role="input"]')
  await page.keyboard.press('Escape')
  await page.waitForFunction(() => window.__cma.calls.some((c) => c[0] === 'stopReply'))
  assert.equal(await calls(page, 'collapse'), 0, 'Esc stopped the reply instead of closing the island')
  await page.evaluate((c) => window.__cma.composer({ ...c, reply: { ...c.reply, streaming: false } }), RUNNING)
  assert.equal(await page.$eval('[data-role="send"]', (b) => b.getAttribute('aria-label')), 'Send', 'back to Send once the reply is done')
})

pageTest('"Stop all work" asks "Stop 3 running tasks?" (focus on Keep going) and only Stop stops them', async (page) => {
  await page.click('.compose-stopall-btn')
  assert.equal(await page.$eval('.compose-stopall-q', (n) => n.textContent), 'Stop 3 running tasks?')
  assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Keep going')
  assert.equal(await page.$eval('[data-role="send"]', (b) => b.getAttribute('aria-label')), 'Stop reply', 'both stops at once')
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'island-stop-all-confirm.png') })
  await page.click('text=Keep going')
  assert.equal(await calls(page, 'stopAll'), 0)
  await page.click('.compose-stopall-btn')
  await page.click('.compose-stopall .compose-stopall-btn')
  await page.waitForFunction(() => window.__cma.calls.some((c) => c[0] === 'stopAll'))
  await page.evaluate((c) => window.__cma.composer({ ...c, stoppable: undefined }), RUNNING)
  assert.equal(await page.$eval('.compose-stopall', (n) => n.hidden), true, 'gone once nothing is running')
})
