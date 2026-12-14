// The island page's Manager composer, in Playwright on a paused fake clock
// (every frame is the test's to run): a click asks main to open it; open,
// the shell springs to 440 wide with 24px corners and 18px shoulders, and its
// rows come in 90ms later, 40ms apart, blur clearing; the composer is the
// shared shell (composer.css): 52px at rest, [+] leading, mic and a 36px send
// trailing, growing with Shift+Enter lines; Enter sends; the reply comes in as if typed; Esc takes
// the content out over 280ms before asking main to close, then the shell
// closes. Reduced motion: opacity fades. Skipped where Playwright (or its
// Chromium) is not installed.

const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const { pathToFileURL } = require('node:url')

let pw = null
try { pw = require('playwright') } catch {}

const ISLAND_URL = pathToFileURL(path.join(__dirname, '../src/island.html')).href

function stubBridge () {
  const cma = (window.__cma = { calls: [], sendResult: true })
  const on = (name) => (fn) => { cma[name] = fn }
  const call = (name) => (...args) => { cma.calls.push([name, ...args]) }
  window.cmaIsland = {
    ...Object.fromEntries(['ready', 'drag', 'hover', 'activate', 'compose', 'collapse', 'openInApp', 'openApp', 'move', 'reportHitRects', 'reportHeight', 'resetSession', 'openLink', 'openAttachment', 'copy', 'attachment', 'openAction'].map((n) => [n, call(n)])),
    stageFiles: async (files) => { cma.calls.push(['stageFiles', files.map((f) => [f.name, f.type, f.data ? f.data.length : null])]); return true },
    onView: on('view'),
    onLayout: on('layout'),
    onAvatarCss: on('css'),
    onChatCss: on('chatCss'),
    onComposer: on('composer'),
    send: async (text) => { cma.calls.push(['send', text]); return cma.hold ? new Promise((resolve) => { cma.release = resolve }) : cma.sendResult },
    answer: async () => false,
    decide: async () => false,
    voiceMemo: async (id) => { cma.calls.push(['voiceMemo', id]); return null },
    resume: async (id) => { cma.calls.push(['resume', id]); return cma.resumeResult || { ok: true } },
    noticeAction: async (...args) => { cma.calls.push(['noticeAction', ...args]); return args.length > 1 ? (cma.noticeResult || { ok: true }) : undefined },
  }
}

const VIEW = { idle: true, mode: 'idle', bot: { id: 'manager', name: 'Max', avatar_color: '#231d1b', avatar_shape: 'circle' }, chip: { kind: 'idle', label: 'All quiet' }, badge: 0, detail: '', pending: null }
const PILL = { centre: 260, width: 212, height: 32, edge: 'top', wrap: false, notchWidth: 0, screenX: 900 }
const CLOSED = { expanded: false, focused: false, composing: false, draggable: true, dragging: false, snapped: false, pill: PILL }
const OPEN = { ...CLOSED, expanded: true, focused: true, composing: true }
const COMPOSER = { manager: { id: 'manager', name: 'Max', avatar_color: '#231d1b', avatar_shape: 'circle' }, history: [{ id: '3', role: 'assistant', body: 'The launch plan is ready.' }, { id: '4', role: 'assistant', body: 'Ada needs a review.' }], sent: null, awaiting: false, reply: null, error: null, fresh: false }

let browser = null
let launchError = null
test.before(async () => {
  if (!pw) return
  try { browser = await pw.chromium.launch() } catch (err) { launchError = err }
})
test.after(async () => { if (browser) await browser.close() })

const pageTest = (name, fn, { reducedMotion = 'no-preference' } = {}) => test(name, { skip: !pw && 'Playwright is not installed', timeout: 60_000 }, async (t) => {
  if (launchError) return t.skip(`Chromium did not launch: ${launchError.message}`)
  const context = await browser.newContext({ viewport: { width: 520, height: 320 }, reducedMotion })
  const page = await context.newPage()
  await page.addInitScript(stubBridge)
  await page.clock.install({ time: 0 })
  await page.clock.pauseAt(1000)
  try {
    await page.goto(ISLAND_URL)
    await page.evaluate(({ view, layout }) => { window.__cma.view(view); window.__cma.layout(layout) }, { view: VIEW, layout: CLOSED })
    await page.clock.runFor(600)
    await fn(page)
  } finally {
    await context.close()
  }
})

const calls = (page, name) => page.evaluate((name) => window.__cma.calls.filter((c) => c[0] === name), name)
const box = (page, sel) => page.locator(sel).first().boundingBox()
const cs = (page, sel, prop) => page.locator(sel).first().evaluate((el, prop) => getComputedStyle(el)[prop], prop)
const open = async (page, composer = COMPOSER) => {
  await page.evaluate(({ layout, composer }) => { window.__cma.composer(composer); window.__cma.layout(layout) }, { layout: OPEN, composer })
}
const rowOpacity = (page) => page.evaluate(() => [...document.querySelector('[data-role="compose"]').children].filter((n) => n.getClientRects().length > 0).map((n) => Number(n.style.opacity === '' ? 1 : n.style.opacity)))

pageTest('a click on the bar asks main for the composer', async (page) => {
  await page.click('[data-role="bar"]')
  assert.deepEqual(await calls(page, 'compose'), [['compose']])
})

pageTest('open: 440 wide, 24px corners, 18px shoulders and the open shadow; rows 90ms later, 40ms apart', async (page) => {
  await open(page)
  // Before 90ms no row has started.
  await page.clock.runFor(80)
  // Header, the session, "Open session · Reset", the composer.
  assert.deepEqual(await rowOpacity(page), [0, 0, 0, 0])
  // Row one at 90ms, row two at 130ms, row three at 170ms.
  await page.clock.runFor(30)
  let o = await rowOpacity(page)
  assert.ok(o[0] > 0 && o[1] === 0 && o[2] === 0, `only the first row has begun (${o})`)
  await page.clock.runFor(40)
  o = await rowOpacity(page)
  assert.ok(o[1] > 0 && o[2] === 0, `then the second (${o})`)
  const blurring = await page.locator('[data-role="compose"] > :first-child').evaluate((n) => n.style.filter)
  assert.match(blurring, /^blur\(/, 'blur clearing as it comes in')
  await page.clock.runFor(1500)
  assert.deepEqual(await rowOpacity(page), [1, 1, 1, 1])
  const b = await box(page, '#island')
  assert.equal(Math.round(b.width), 440)
  assert.equal(await cs(page, '.island-clip', 'borderBottomLeftRadius'), '24px')
  assert.equal((await box(page, '.shoulder-start')).width, 18)
  // The shadow is a CSS transition, on the browser's own clock rather than the paused one.
  await page.evaluate(() => Promise.all(document.getAnimations().map((a) => a.finished.catch(() => {}))))
  assert.match(await cs(page, '#island', 'filter'), /drop-shadow\(rgba\(0, 0, 0, 0\.55\) 0px 0px 12px\)/)
  assert.equal(await page.evaluate(() => document.activeElement?.dataset.role), 'input', 'focus in the composer')
})

pageTest('the composer: the shared shell — 52px, 15px text; [+] at the leading edge, mic then a 36px send at the trailing edge', async (page) => {
  await open(page)
  await page.clock.runFor(1500)
  assert.equal(Math.round((await box(page, '.composer-pill')).height), 52)
  assert.equal(await cs(page, '.composer-pill', 'borderTopLeftRadius'), '24px')
  assert.equal(await cs(page, '.composer-pill', 'backgroundColor'), 'rgb(37, 37, 37)', 'the dark shell')
  assert.equal(await cs(page, '[data-role="input"]', 'fontSize'), '15px')
  assert.equal(await page.locator('[data-role="mic"]').isVisible(), true)
  assert.equal(await page.locator('[data-role="send"]').isVisible(), true)
  assert.equal(await page.locator('[data-role="send"]').isDisabled(), true, 'nothing to send yet')
  const actions = await box(page, '[data-role="compose-actions"]')
  const pill = await box(page, '.composer-pill')
  assert.deepEqual([actions.width, actions.height], [36, 36], 'a 36px [+] circle')
  assert.ok(actions.x - pill.x < 10, 'actions at the leading edge')
  assert.equal(await page.locator('[data-role="compose-actions"]').getAttribute('aria-haspopup'), 'menu')
  await page.fill('[data-role="input"]', 'Show me the plan')
  assert.equal(await page.locator('[data-role="mic"]').isVisible(), true, 'the mic stays, just left of send')
  assert.equal(await page.locator('[data-role="send"]').isDisabled(), false)
  const send = await box(page, '[data-role="send"]')
  const mic = await box(page, '[data-role="mic"]')
  assert.deepEqual([send.width, send.height], [36, 36])
  assert.ok(mic.x + mic.width <= send.x + 1 && send.x - (mic.x + mic.width) < 4, 'mic immediately left of send')
  assert.ok(pill.x + pill.width - (send.x + send.width) < 10, 'send at the trailing edge')
  assert.equal(await cs(page, '[data-role="send"]', 'backgroundColor'), 'rgb(35, 29, 27)', "send in the Manager's colour")
  assert.equal(await page.locator('.compose-line').count(), 2, 'the session so far')
})

pageTest('the composer grows: Shift+Enter adds a line, the field takes its own row, and the island holds at 440px', async (page) => {
  const long = 'A long answer.\n'.repeat(40).trim()
  await open(page, { ...COMPOSER, history: [{ id: '1', role: 'assistant', body: long }] })
  await page.clock.runFor(1500)
  await page.fill('[data-role="input"]', 'one')
  await page.press('[data-role="input"]', 'Shift+Enter')
  await page.locator('[data-role="input"]').pressSequentially('two')
  assert.equal(await page.inputValue('[data-role="input"]'), 'one\ntwo', 'Shift+Enter is a new line, not a send')
  assert.deepEqual(await calls(page, 'send'), [])
  await page.clock.runFor(400)
  assert.equal(await page.locator('.composer-pill').evaluate((n) => n.classList.contains('is-multiline')), true)
  assert.equal(Math.round((await box(page, '[data-role="input"]')).height), 68, 'two 24px lines and the field padding')
  await page.fill('[data-role="input"]', Array.from({ length: 20 }, (_, i) => `line ${i}`).join('\n'))
  await page.clock.runFor(400)
  assert.equal(Math.round((await box(page, '[data-role="input"]')).height), 176, "capped at 40% of the island's 440px")
  assert.ok((await box(page, '.island-clip')).height <= 440, 'the island holds at its window')
  const pill = await box(page, '.composer-pill')
  const clip = await box(page, '.island-clip')
  assert.ok(pill.y + pill.height <= clip.y + clip.height, 'the composer is never cut off')
})

pageTest('the whole session, unclamped and scrollable; "Open session · Reset" between it and the composer', async (page) => {
  const long = 'A long answer.\n'.repeat(40).trim()
  const history = [
    { id: '1', role: 'user', body: 'What changed this week?' },
    { id: '2', role: 'assistant', body: long },
    { id: '3', role: 'user', body: 'And the island?' },
    { id: '4', role: 'assistant', body: 'It shows the whole session now.' },
  ]
  await open(page, { ...COMPOSER, history })
  await page.clock.runFor(1500)
  assert.equal(await page.locator('.compose-line.is-mine').count(), 2, 'your messages')
  assert.equal(await page.locator('.compose-line.is-theirs').count(), 2, "the Manager's")
  // Whole, line breaks kept: nothing clamped to a line or two.
  assert.equal(await page.locator('.compose-line.is-theirs').first().textContent(), long)
  const full = await page.locator('.compose-line.is-theirs').first().evaluate((el) => el.scrollHeight <= el.clientHeight + 1)
  assert.equal(full, true, 'the long answer is not cut off')
  // The session scrolls inside its box, newest in view.
  const lines = page.locator('[data-role="lines"]')
  const [scrollHeight, clientHeight, scrollTop] = await lines.evaluate((el) => [el.scrollHeight, el.clientHeight, el.scrollTop])
  assert.ok(scrollHeight > clientHeight, 'taller than its box, so it scrolls')
  assert.ok(scrollHeight - scrollTop - clientHeight < 2, 'scrolled to the newest message')
  // The row sits under the chat and above the composer, in small text.
  const row = await box(page, '[data-role="session"]')
  assert.ok(row.y >= (await box(page, '[data-role="lines"]')).y + clientHeight - 1, 'below the chat')
  assert.ok(row.y + row.height <= (await box(page, '.composer-pill')).y, 'above the composer')
  assert.equal(await cs(page, '[data-role="session-open"]', 'fontSize'), '11px')
  await page.locator('[data-role="session-open"]').evaluate((el) => el.click())
  assert.deepEqual(await calls(page, 'openInApp'), [['openInApp', 'manager']])
  await page.locator('[data-role="session-reset"]').evaluate((el) => el.click())
  assert.deepEqual(await calls(page, 'resetSession'), [['resetSession']])
  // After Reset main sends an empty, fresh session: Reset waits for a send.
  await page.evaluate((c) => window.__cma.composer({ ...c, history: [], fresh: true }), COMPOSER)
  assert.equal(await page.locator('.compose-line').count(), 0)
  assert.equal(await page.locator('[data-role="session-reset"]').isDisabled(), true)
})

pageTest('Enter sends; the dots while the reply comes; a reply that arrives whole comes in as if typed', async (page) => {
  await open(page)
  await page.clock.runFor(1500)
  await page.fill('[data-role="input"]', 'Show me the plan')
  await page.press('[data-role="input"]', 'Enter')
  assert.deepEqual(await calls(page, 'send'), [['send', 'Show me the plan']])
  assert.equal(await page.inputValue('[data-role="input"]'), '', 'cleared once main took it')
  await page.evaluate((c) => window.__cma.composer({ ...c, sent: { body: 'Show me the plan' }, awaiting: true }), COMPOSER)
  assert.equal(await page.locator('.compose-typing').count(), 1)
  assert.equal(await page.locator('.compose-line.is-sent').textContent(), 'Show me the plan')
  // Grok Bot, dark: yours an 18% light wash with light ink, no tail; the
  // dots are a reply bubble (36px, 6px dots), labelled, with no word shown,
  // under the working row (the Manager's face and "Thinking").
  assert.equal(await cs(page, '.compose-line.is-sent', 'backgroundColor'), 'rgba(245, 245, 245, 0.18)')
  assert.equal(await cs(page, '.compose-line.is-sent', 'color'), 'rgb(245, 245, 245)')
  assert.equal(await page.locator('.compose-line.is-sent').evaluate((el) => getComputedStyle(el, '::after').content), 'none', 'no tail')
  const typing = page.locator('.compose-typing')
  assert.equal(await typing.getAttribute('role'), 'status')
  assert.equal(await typing.getAttribute('aria-label'), 'The Manager is replying')
  assert.equal(await typing.locator('span').count(), 3)
  assert.equal((await typing.textContent()).trim(), '')
  assert.equal(await cs(page, '.compose-typing', 'backgroundColor'), 'rgba(245, 245, 245, 0.04)')
  assert.equal(await cs(page, '.compose-typing span', 'width'), '6px')
  assert.equal(await cs(page, '.compose-typing span', 'animationName'), 'typing-hop')
  assert.equal(await cs(page, '.compose-typing span', 'animationDuration'), '1.4s')
  assert.equal(await typing.evaluate((el) => getComputedStyle(el, '::after').content), 'none', 'no tail')
  assert.equal(Math.round((await box(page, '.compose-typing')).height), 36)
  assert.equal(await page.locator('.compose-work .working-line').textContent(), 'Thinking')
  const reply = 'Here is the plan: ship Tuesday, announce Wednesday, review Friday.'
  await page.evaluate(({ c, reply }) => window.__cma.composer({ ...c, sent: { body: 'Show me the plan' }, awaiting: false, reply: { id: 'r1', body: reply } }), { c: COMPOSER, reply })
  await page.clock.runFor(200)
  const part = await page.locator('.compose-line.is-reply').textContent()
  assert.ok(part.length > 0 && part.length < reply.length, `part of it so far (${part.length})`)
  assert.ok(reply.startsWith(part))
  await page.clock.runFor(2000)
  assert.equal(await page.locator('.compose-line.is-reply').textContent(), reply)
  assert.equal(await cs(page, '.compose-line.is-reply', 'backgroundColor'), 'rgba(245, 245, 245, 0.04)', "the Manager's reply is a reply bubble")
  assert.equal(await cs(page, '.compose-line.is-reply', 'alignSelf'), 'flex-start')
  // The same reply again does not start over.
  await page.evaluate(({ c, reply }) => window.__cma.composer({ ...c, sent: { body: 'Show me the plan' }, reply: { id: 'r1', body: reply } }), { c: COMPOSER, reply })
  assert.equal(await page.locator('.compose-line.is-reply').textContent(), reply)
})

pageTest('a send main refused keeps the text and says so', async (page) => {
  await open(page)
  await page.clock.runFor(1500)
  await page.evaluate(() => { window.__cma.sendResult = false })
  await page.fill('[data-role="input"]', 'Hello')
  await page.press('[data-role="input"]', 'Enter')
  assert.equal(await page.inputValue('[data-role="input"]'), 'Hello')
  await page.evaluate((c) => window.__cma.composer({ ...c, error: 'send' }), COMPOSER)
  assert.match(await page.locator('.compose-line.is-error').textContent(), /Couldn’t send that/)
})

pageTest('Enter: the sent line and the dots at once, before main answers (the POST can take seconds)', async (page) => {
  await open(page, { ...COMPOSER, error: 'timeout' })
  await page.clock.runFor(1500)
  await page.evaluate(() => { window.__cma.hold = true })
  await page.fill('[data-role="input"]', 'Show me the plan')
  await page.press('[data-role="input"]', 'Enter')
  // No push from main yet, no frame run: already there.
  assert.equal(await page.locator('.compose-line.is-sent').textContent(), 'Show me the plan')
  assert.equal(await page.locator('.compose-typing').count(), 1)
  assert.equal(await page.locator('.compose-line.is-error').count(), 0, 'an old error gives way')
  assert.equal(await page.inputValue('[data-role="input"]'), '', 'the text went up as the sent line')
  assert.equal(await page.locator('[data-role="send"]').isDisabled(), true, 'one at a time')
  // Main's own push for it (pending), then its answer: the reply, no dots.
  await page.evaluate((c) => window.__cma.composer({ ...c, sent: { body: 'Show me the plan' }, awaiting: true, pending: true }), COMPOSER)
  assert.equal(await page.locator('.compose-typing').count(), 1)
  await page.evaluate((c) => window.__cma.composer({ ...c, sent: { body: 'Show me the plan' }, awaiting: false, reply: { id: 'r1', body: 'Here.' } }), COMPOSER)
  assert.equal(await page.locator('.compose-typing').count(), 0)
  await page.evaluate(() => window.__cma.release(true))
  await page.clock.runFor(500)
  assert.equal(await page.locator('.compose-line.is-reply').textContent(), 'Here.')
  assert.equal(await page.inputValue('[data-role="input"]'), '')
})

pageTest('the dots are not held still while composing (the open island is not ambient-paused)', async (page) => {
  await open(page)
  await page.clock.runFor(1500)
  await page.evaluate(() => { window.__cma.hold = true })
  await page.fill('[data-role="input"]', 'Hi')
  await page.press('[data-role="input"]', 'Enter')
  assert.equal(await page.evaluate(() => document.visibilityState), 'visible')
  assert.equal(await page.evaluate(() => document.documentElement.dataset.ambient ?? null), null)
  assert.equal(await cs(page, '.compose-typing span', 'animationPlayState'), 'running')
})

pageTest('a send that fails after the optimistic line: the text comes back to the field, and the error shows', async (page) => {
  await open(page)
  await page.clock.runFor(1500)
  await page.evaluate(() => { window.__cma.hold = true })
  await page.fill('[data-role="input"]', 'Hello there')
  await page.press('[data-role="input"]', 'Enter')
  assert.equal(await page.locator('.compose-typing').count(), 1)
  // Main: pending, then the failure (error, nothing sent), then false.
  await page.evaluate((c) => window.__cma.composer({ ...c, sent: { body: 'Hello there' }, awaiting: true, pending: true }), COMPOSER)
  await page.evaluate((c) => window.__cma.composer({ ...c, error: 'send' }), COMPOSER)
  await page.evaluate(() => window.__cma.release(false))
  await page.clock.runFor(100)
  assert.equal(await page.inputValue('[data-role="input"]'), 'Hello there')
  assert.equal(await page.locator('.compose-typing').count(), 0)
  assert.equal(await page.locator('.compose-line.is-sent').count(), 0)
  assert.match(await page.locator('.compose-line.is-error').textContent(), /Couldn’t send that/)
})

pageTest('Esc: the content out over 280ms, then main is asked to close; then the shell closes', async (page) => {
  await open(page)
  await page.clock.runFor(1500)
  await page.keyboard.press('Escape')
  await page.clock.runFor(70)
  // Main re-sends the open layout meanwhile (a height report): Esc still wins.
  await page.evaluate((layout) => window.__cma.layout(layout), OPEN)
  await page.clock.runFor(70)
  const mid = await rowOpacity(page)
  assert.ok(mid.every((o) => o > 0.3 && o < 0.7), `half out (${mid})`)
  assert.deepEqual(await calls(page, 'collapse'), [], 'not yet')
  await page.clock.runFor(160)
  assert.deepEqual(await calls(page, 'collapse'), [['collapse']], 'after 280ms')
  await page.evaluate((layout) => window.__cma.layout(layout), CLOSED)
  await page.clock.runFor(100)
  const closing = await box(page, '#island')
  assert.ok(closing.width < 440 && closing.width > 212, `the shell closing (${closing.width})`)
  await page.clock.runFor(1500)
  assert.equal(Math.round((await box(page, '#island')).width), 212)
  assert.equal(await page.locator('[data-role="compose"]').isHidden(), true)
  assert.equal(Math.round((await box(page, '#island')).height), 32)
  assert.equal(await cs(page, '.island-clip', 'borderBottomLeftRadius'), '16px')
})

pageTest('closed from main (a click away): the content goes first, then the shell', async (page) => {
  await open(page)
  await page.clock.runFor(1500)
  await page.evaluate((layout) => window.__cma.layout(layout), CLOSED)
  await page.clock.runFor(140)
  assert.equal(Math.round((await box(page, '#island')).width), 440, 'still open while the content leaves')
  await page.clock.runFor(1500)
  assert.equal(Math.round((await box(page, '#island')).width), 212)
})

pageTest('the mic and Open in app carry on in the app', async (page) => {
  await open(page)
  await page.clock.runFor(1500)
  await page.click('[data-role="mic"]')
  await page.click('[data-role="compose-open"]')
  assert.deepEqual(await calls(page, 'openInApp'), [['openInApp', 'manager'], ['openInApp', 'manager']])
})

pageTest('the web chat tokens: the sheet\'s dark block restyles the composer', async (page) => {
  await open(page)
  await page.clock.runFor(1500)
  await page.evaluate(() => window.__cma.chatCss({ css: ':root { --composer-bg: #ffffff; } :root[data-theme="dark"] { --composer-bg: rgb(1, 2, 3); }' }))
  assert.equal(await cs(page, '.composer-pill', 'backgroundColor'), 'rgb(1, 2, 3)', 'the dark block wins: the island is always dark')
})

pageTest('reduced motion: opening and closing are 150ms opacity fades', async (page) => {
  await open(page)
  assert.equal(Math.round((await box(page, '#island')).width), 440, 'no width spring')
  assert.equal(await page.locator('[data-role="compose"]').evaluate((n) => n.style.opacity), '0')
  await page.clock.runFor(80)
  const mid = Number(await page.locator('[data-role="compose"]').evaluate((n) => n.style.opacity))
  assert.ok(mid > 0.3 && mid < 0.7, `fading in (${mid})`)
  await page.clock.runFor(100)
  assert.equal(await page.locator('[data-role="compose"]').evaluate((n) => n.style.opacity), '')
  assert.deepEqual(await page.locator('[data-role="compose"] > :first-child').evaluate((n) => [n.style.filter, n.style.transform]), ['', ''])
  await page.keyboard.press('Escape')
  await page.clock.runFor(100)
  assert.deepEqual(await calls(page, 'collapse'), [], 'fading out')
  await page.clock.runFor(100)
  assert.deepEqual(await calls(page, 'collapse'), [['collapse']], 'after a 150ms fade (to the next frame)')
}, { reducedMotion: 'reduce' })

pageTest('closed and opened again before the content has gone: it comes back, visible', async (page) => {
  await open(page)
  await page.clock.runFor(1500)
  await page.evaluate((layout) => window.__cma.layout(layout), CLOSED)
  await page.clock.runFor(100)
  await open(page)
  await page.clock.runFor(2000)
  assert.deepEqual(await rowOpacity(page), [1, 1, 1, 1])
  assert.equal(Math.round((await box(page, '#island')).width), 440)
})

pageTest('the card (a question, a preview) opens 420 wide, OpenBot\'s expanded width; the composer 440', async (page) => {
  const question = { ...VIEW, idle: false, mode: 'question', chip: { kind: 'question', label: 'Questions' }, badge: 1, pending: { id: 'm1', kind: 'question', prompt: 'Which region?', options: [{ id: 'us', label: 'US East' }], allow_other: false, multi: false, actionable: true } }
  await page.evaluate(({ view, layout }) => { window.__cma.view(view); window.__cma.layout(layout) }, { view: question, layout: { ...CLOSED, expanded: true, focused: true } })
  await page.clock.runFor(1500)
  assert.equal(Math.round((await box(page, '#island')).width), 420)
})

pageTest('a streaming reply comes in word by word within 600ms (Parity P12): one line that grows in place, never re-typed, no flicker', async (page) => {
  await open(page)
  await page.clock.runFor(1500)
  const sent = { body: 'Plan my week' }
  const push = (reply, awaiting = true) => page.evaluate(({ c, sent, reply, awaiting }) => window.__cma.composer({ ...c, sent, awaiting, reply }), { c: COMPOSER, sent, reply, awaiting })
  await push(null)
  assert.equal(await page.locator('.compose-typing').count(), 1, 'dots until the first beat')
  await push({ id: '9', body: 'On it.', streaming: true })
  assert.equal(await page.locator('.compose-typing').count(), 0)
  // The beat's words come in (reply-reveal.js): all there within 600ms.
  await page.clock.runFor(650)
  assert.equal(await page.locator('.compose-line.is-reply').textContent(), 'On it.')
  await page.evaluate(() => { window.__line = document.querySelector('.compose-line.is-reply') })
  await push({ id: '9', body: 'On it.\n\nDone.', streaming: true })
  // The next beat carries on from where the reveal was: never back to empty.
  await page.clock.runFor(32)
  assert.match(await page.locator('.compose-line.is-reply').textContent(), /^On it\./)
  await page.clock.runFor(650)
  assert.equal(await page.locator('.compose-line.is-reply').textContent(), 'On it.\n\nDone.')
  assert.equal(await page.evaluate(() => window.__line === document.querySelector('.compose-line.is-reply')), true, 'the same element, grown')
  assert.equal(await page.locator('.compose-line.is-reply[data-streaming]').count(), 1)
  // Settled: the same line, the same text, nothing starts over.
  await push({ id: '9', body: 'On it.\n\nDone.', streaming: false }, false)
  await page.clock.runFor(2000)
  assert.equal(await page.locator('.compose-line.is-reply').textContent(), 'On it.\n\nDone.')
  assert.equal(await page.evaluate(() => window.__line === document.querySelector('.compose-line.is-reply')), true)
  assert.equal(await page.locator('.compose-line.is-reply[data-streaming]').count(), 0)
})

// Chat parity with the dock's quick chat (widget.css .message), Grok Bot's
// bubble: 15px/24px, 7px 12px padding; every bubble, a code block or a table
// reply too, at most min(80%, 560px, 100% - 82px) wide; runs marked with the
// classes chat-format.js gives the dock, joined to 6px on the speaker's side,
// no tail; the error row red and not a bubble.
const PARITY = [
  { id: '1', role: 'user', body: 'What is in the plan?' },
  { id: '2', role: 'user', body: 'And who reviews it?' },
  { id: '3', role: 'assistant', body: 'Ship Tuesday.' },
  { id: '4', role: 'assistant', body: 'A long answer that goes on and on so the bubble reaches its widest, well past what fits on a single line of the island.' },
]
const widthShare = (page, sel) => page.evaluate((sel) => {
  const box = document.querySelector('[data-role="lines"]')
  const node = [...document.querySelectorAll(sel)].pop()
  return node.getBoundingClientRect().width / box.clientWidth
}, sel)

pageTest('parity: 15px/24px type and 7px 12px padding, as the dock', async (page) => {
  await open(page, { ...COMPOSER, history: PARITY })
  await page.clock.runFor(1500)
  for (const sel of ['.compose-line.is-mine', '.compose-line.is-theirs']) {
    assert.equal(await cs(page, sel, 'fontSize'), '15px', sel)
    assert.equal(await cs(page, sel, 'lineHeight'), '24px', sel)
    assert.equal(await cs(page, sel, 'padding'), '7px 12px', sel)
  }
  assert.equal(Math.round((await box(page, '.compose-line.is-theirs')).height), 38, 'a one-line bubble is 38px')
})

const maxShare = (page) => page.evaluate(() => {
  const box = document.querySelector('[data-role="lines"]')
  const s = getComputedStyle(box)
  const w = box.clientWidth - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight)
  return Math.min(w * 0.8, 560, w - 82) / box.clientWidth
})

pageTest('parity: every bubble at most min(80%, 560px, 100% - 82px), a code block or a table reply too (marked is-rich)', async (page) => {
  await open(page, { ...COMPOSER, history: PARITY })
  await page.clock.runFor(1500)
  const cap = await maxShare(page)
  const share = await widthShare(page, '.compose-line.is-theirs')
  assert.ok(Math.abs(share - cap) < 0.01, `a long bubble stops at the cap (${share.toFixed(3)} vs ${cap.toFixed(3)})`)
  const code = 'Here it is:\n```js\nconst plan = ["ship Tuesday", "announce Wednesday", "review Friday", "retro Monday"]\n```'
  const table = '| Day | What | Who |\n|---|---|---|\n| Tue | Ship the launch build | Ada and the release crew |'
  for (const body of [code, table]) {
    await page.evaluate(({ c, body }) => window.__cma.composer({ ...c, sent: { body: 'Show me' }, reply: { id: 'r-' + body.length, body, streaming: true } }), { c: { ...COMPOSER, history: PARITY }, body })
    assert.equal(await page.locator('.compose-line.is-reply.is-rich').count(), 1)
    const wide = await widthShare(page, '.compose-line.is-reply')
    assert.ok(wide <= cap + 0.005, `the same cap (${wide.toFixed(3)})`)
  }
  // Plain text with a pipe in it is not a table.
  await page.evaluate((c) => window.__cma.composer({ ...c, sent: { body: 'Show me' }, reply: { id: 'r-plain', body: 'Use a | b here', streaming: true } }), { ...COMPOSER, history: PARITY })
  assert.equal(await page.locator('.compose-line.is-reply.is-rich').count(), 0)
})

pageTest('parity: runs marked as the dock marks them — 6px joined corners on the speaker\'s side only, no tail, 16px between runs', async (page) => {
  await open(page, { ...COMPOSER, history: PARITY })
  await page.clock.runFor(1500)
  const marks = await page.locator('.compose-line').evaluateAll((ns) => ns.map((n) => [n.classList.contains('is-group-start'), n.classList.contains('is-group-end'), getComputedStyle(n, '::after').content !== 'none']))
  assert.deepEqual(marks, [[true, false, false], [false, true, false], [true, false, false], [false, true, false]])
  const corners = (sel, i) => page.locator(sel).nth(i).evaluate((n) => { const s = getComputedStyle(n); return [s.borderTopLeftRadius, s.borderTopRightRadius, s.borderBottomRightRadius, s.borderBottomLeftRadius] })
  assert.deepEqual(await corners('.compose-line.is-mine', 0), ['18px', '18px', '6px', '18px'], 'joined below, on the right')
  assert.deepEqual(await corners('.compose-line.is-mine', 1), ['18px', '6px', '18px', '18px'], 'the last of a run: round below')
  assert.deepEqual(await corners('.compose-line.is-theirs', 0), ['18px', '18px', '18px', '6px'])
  assert.deepEqual(await corners('.compose-line.is-theirs', 1), ['6px', '18px', '18px', '18px'])
  const finish = await page.locator('.compose-line.is-theirs').first().evaluate((n) => [getComputedStyle(n).backgroundImage, (getComputedStyle(n).boxShadow.match(/inset/g) || []).length])
  assert.match(finish[0], /^linear-gradient\(/)
  assert.equal(finish[1], 3, 'the finish: two highlights and the hairline')
  const gapTo = (i) => page.locator('.compose-line').nth(i).evaluate((n) => n.getBoundingClientRect().top - n.previousElementSibling.getBoundingClientRect().bottom)
  assert.equal(Math.round(await gapTo(1)), 4, '4px in a run')
  assert.equal(Math.round(await gapTo(2)), 16, '16px on a change of speaker')
})

pageTest('parity: the error row is red text outside any bubble', async (page) => {
  await open(page, { ...COMPOSER, history: PARITY, sent: { body: 'Ship it' }, error: 'send' })
  await page.clock.runFor(1500)
  const err = page.locator('.compose-line.is-error')
  assert.equal(await err.count(), 1)
  assert.equal(await cs(page, '.compose-line.is-error', 'color'), 'rgb(255, 138, 141)')
  assert.equal(await cs(page, '.compose-line.is-error', 'backgroundColor'), 'rgba(0, 0, 0, 0)', 'no bubble fill')
  assert.equal(await cs(page, '.compose-line.is-error', 'borderTopLeftRadius'), '0px')
  assert.equal(await cs(page, '.compose-line.is-error', 'paddingLeft'), '0px')
  assert.equal(await err.evaluate((n) => getComputedStyle(n, '::after').content), 'none', 'no tail')
  assert.equal(await err.evaluate((n) => n.classList.contains('is-group-start') || n.classList.contains('is-group-end')), false)
  // The sent bubble before it still ends its run.
  assert.equal(await page.locator('.compose-line.is-sent').evaluate((n) => n.classList.contains('is-group-end')), true)
})

pageTest('markdown replies: bold, lists, a code block with Copy, a table that scrolls, safe links only; attachments are thumbnails and cards', async (page) => {
  const reply = 'Here is **the plan**:\n\n- ship\n- announce\n\n```js\nconst a = 1\n```\n\n| Day | What |\n|---|---|\n| Tue | Ship the launch build to everyone on the list |\n\n[docs](https://example.com/docs) [bad](javascript:alert(1)) <img src=x onerror="window.__pwned=1">'
  const shot = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
  await page.route('https://configuremyai.com/desktop/attachments/**', (route) => route.fulfill({ status: 200, contentType: 'image/png', body: Buffer.from(shot.split(',')[1], 'base64') }))
  await open(page, { ...COMPOSER, history: [
    { id: '1', role: 'user', body: 'Look', attachments: [{ kind: 'image', name: 'shot.png', mime: 'image/png', size: 70, url: 'https://configuremyai.com/desktop/attachments/x/shot.png' }, { kind: 'file', name: 'report.pdf', mime: 'application/pdf', size: 2048, url: 'https://configuremyai.com/desktop/attachments/y/report.pdf' }] },
    { id: '2', role: 'assistant', body: reply },
  ], outgoing: null, attachments: { files: [{ id: 'f1', name: 'next.png', size: 70, mime: 'image/png', preview: shot }], refusals: [] } })
  await page.clock.runFor(1500)
  const bubble = page.locator('.compose-line.is-theirs.is-md')
  assert.equal(await bubble.locator('strong').textContent(), 'the plan')
  assert.equal(await bubble.locator('ul li').count(), 2)
  assert.equal(await bubble.locator('.md-codeblock code').textContent(), 'const a = 1')
  assert.equal(await cs(page, '.md-table-scroll', 'overflowX'), 'auto')
  assert.equal(await bubble.locator('a').count(), 1, 'only the https link is a link')
  assert.equal(await bubble.locator('a').getAttribute('href'), 'https://example.com/docs')
  assert.equal(await bubble.locator('img').count(), 0, 'HTML in a reply is never markup')
  assert.doesNotMatch(await bubble.textContent(), /<img|onerror/, 'and, like any tag, it is taken out (chat-directives.js)')
  assert.equal(await page.evaluate(() => window.__pwned), undefined)
  await bubble.locator('a').click()
  await bubble.locator('.md-codeblock .md-copy').click()
  assert.deepEqual(await calls(page, 'openLink'), [['openLink', 'https://example.com/docs']])
  assert.deepEqual(await calls(page, 'copy'), [['copy', 'const a = 1']])
  // The person's message: the picture as a thumbnail, the PDF as a card with its name and size.
  const mine = page.locator('.compose-line.is-mine')
  assert.equal(await mine.locator('.att-thumb img').getAttribute('src'), 'https://configuremyai.com/desktop/attachments/x/shot.png')
  assert.match(await mine.locator('.att-card').textContent(), /report\.pdf2 KB/)
  await mine.locator('.att-card').click()
  assert.deepEqual(await calls(page, 'openAttachment'), [['openAttachment', 'https://configuremyai.com/desktop/attachments/y/report.pdf']])
  // The tray: staged files, with remove; send is live with no text.
  assert.equal(await page.locator('[data-role="attach"] .tray-thumb').count(), 1)
  assert.equal(await page.locator('[data-role="send"]').isDisabled(), false)
  // Streaming: a reply cut off inside a fence is a code block, not raw backticks.
  await page.evaluate((c) => window.__cma.composer({ ...c, sent: { body: 'More' }, reply: { id: 'r9', body: 'Try:\n\n```py\nprint(1)', streaming: true } }), COMPOSER)
  await page.clock.runFor(700) // its words come in (reply-reveal.js)
  assert.equal(await page.locator('.compose-line.is-reply .md-codeblock[data-open] code').textContent(), 'print(1)')
  assert.doesNotMatch(await page.locator('.compose-line.is-reply').textContent(), /```/)
})

pageTest('a file dropped or an image pasted on the composer is read and handed to main to stage', async (page) => {
  await open(page)
  await page.clock.runFor(1500)
  await page.evaluate(() => {
    const dt = new DataTransfer()
    dt.items.add(new File([new Uint8Array([1, 2, 3])], 'notes.txt', { type: 'text/plain' }))
    const compose = document.querySelector('[data-role="compose"]')
    compose.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }))
    const paste = new DataTransfer()
    paste.items.add(new File([new Uint8Array([9, 9])], '', { type: 'image/png' }))
    document.querySelector('[data-role="input"]').dispatchEvent(new ClipboardEvent('paste', { clipboardData: paste, bubbles: true, cancelable: true }))
  })
  await page.clock.runFor(100)
  const staged = await calls(page, 'stageFiles')
  assert.deepEqual(staged[0], ['stageFiles', [['notes.txt', 'text/plain', 3]]])
  // A pasted screenshot is named like the web's (Grok parity P10): pasted-<time>.png.
  assert.match(staged[1][1][0][0], /^pasted-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d\.png$/)
  assert.deepEqual(staged[1][1][0].slice(1), ['image/png', 2])
})

// The Manager's action tags (chat-directives.js): even when main hands the
// page a raw tag (an older build, a reply arriving whole), the bubble never
// shows it; a reply streamed through a tag never flashes any of it.
pageTest('action tags: never shown in the history, a whole reply, or a reply streamed through one', async (page) => {
  const tag = '<open_chat config="9th Coding System (7fbb822a-55e1)" summary="Confirm bot creation: Trading Bot" />'
  const reply = `Great! Now, let's confirm the creation of the Trading Bot. ${tag}`
  await open(page, { ...COMPOSER, history: [{ id: '1', role: 'user', body: 'Keep <b>this</b>' }, { id: '2', role: 'assistant', body: `Earlier. ${tag}` }] })
  await page.clock.runFor(600)
  assert.equal(await page.locator('.compose-line.is-theirs').last().textContent(), 'Earlier.')
  assert.equal(await page.locator('.compose-line.is-mine').last().textContent(), 'Keep <b>this</b>', "the user's own words stay as typed")
  // Streamed: every beat, including one that ends inside the tag.
  const seen = []
  for (let n = 20; n <= reply.length; n += 9) {
    await page.evaluate(({ c, body, done }) => window.__cma.composer({ ...c, sent: { body: 'Make a trading bot' }, awaiting: !done, reply: { id: 's1', body, streaming: !done } }), { c: COMPOSER, body: reply.slice(0, n), done: false })
    await page.clock.runFor(50)
    seen.push(await page.locator('.compose-line.is-reply').textContent())
  }
  await page.evaluate(({ c, body }) => window.__cma.composer({ ...c, sent: { body: 'Make a trading bot' }, reply: { id: 's1', body, streaming: false } }), { c: COMPOSER, body: reply })
  await page.clock.runFor(50)
  seen.push(await page.locator('.compose-line.is-reply').textContent())
  for (const text of seen) assert.doesNotMatch(text, /<|open_chat|config=|summary=/, JSON.stringify(text))
  assert.equal(seen.at(-1), "Great! Now, let's confirm the creation of the Trading Bot.")
  // Revealed (a whole reply, typed in): no frame shows part of the tag.
  const frames = []
  await page.evaluate(({ c, body }) => window.__cma.composer({ ...c, sent: { body: 'Again' }, reply: { id: 'w1', body } }), { c: COMPOSER, body: reply })
  for (let i = 0; i < 60; i++) { await page.clock.runFor(40); frames.push(await page.locator('.compose-line.is-reply').textContent()) }
  for (const text of frames) assert.doesNotMatch(text, /<|open_chat|config=/, JSON.stringify(text))
  assert.equal(frames.at(-1), "Great! Now, let's confirm the creation of the Trading Bot.")
})

// A reply's action cards (chat-actions.js): drawn under the words, in the
// history and on a reply once it has settled (after a reveal, too); Open
// sends main only the card's id. Without `actions` nothing is drawn.
pageTest('action cards: under the reply, after its words; Open sends the id; none while streaming', async (page) => {
  const card = { id: '4211', title: 'Trading Bot', subtitle: 'Bot created', label: 'Open', app: true }
  await open(page, { ...COMPOSER, history: [{ id: '1', role: 'user', body: 'Make one' }, { id: '2', role: 'assistant', body: 'Made it.', actions: [card] }, { id: '3', role: 'assistant', body: 'No cards.' }] })
  await page.clock.runFor(600)
  const theirs = page.locator('.compose-line.is-theirs')
  assert.equal(await theirs.nth(0).locator('.action-card').count(), 1)
  assert.equal(await theirs.nth(1).locator('.action-card').count(), 0)
  assert.equal(await theirs.nth(0).locator('.action-title').textContent(), 'Trading Bot')
  assert.equal(await theirs.nth(0).locator('.action-subtitle').textContent(), 'Bot created')
  assert.equal(await theirs.nth(0).locator('.action-open').getAttribute('aria-label'), 'Open: Trading Bot')
  await theirs.nth(0).locator('.action-open').click()
  assert.deepEqual(await calls(page, 'openAction'), [['openAction', '4211']])
  // Streaming: words only. Settled with cards: the cards come in.
  const push = (reply) => page.evaluate(({ c, reply }) => window.__cma.composer({ ...c, sent: { body: 'Make a trading bot' }, reply }), { c: COMPOSER, reply })
  await push({ id: 's1', body: 'The Trading Bot', streaming: true })
  await page.clock.runFor(50)
  assert.equal(await page.locator('.compose-line.is-reply .action-card').count(), 0)
  await push({ id: 's1', body: 'The Trading Bot is ready.', streaming: false, actions: [card] })
  // The last words come in on the settle's quick catch-up (≤250ms), then the cards.
  await page.clock.runFor(300)
  assert.equal(await page.locator('.compose-line.is-reply .action-card').count(), 1)
  assert.equal(await page.locator('.compose-line.is-reply').evaluate((n) => n.firstChild.textContent), 'The Trading Bot is ready.')
  // A whole reply, typed in: the card comes once the words are all there.
  await push({ id: 'w1', body: 'Here is the second one, ready to go.', actions: [{ ...card, id: '4300', title: 'Second' }] })
  await page.clock.runFor(100)
  assert.equal(await page.locator('.compose-line.is-reply .action-card').count(), 0, 'not while it types')
  await page.clock.runFor(2000)
  assert.equal(await page.locator('.compose-line.is-reply .action-title').textContent(), 'Second')
  // Its cards arriving with a later view (the refetch) still show.
  await push({ id: 'w2', body: 'Third.' })
  await page.clock.runFor(1000)
  await push({ id: 'w2', body: 'Third.', actions: [{ ...card, id: '4301', title: 'Third card' }] })
  await page.clock.runFor(50)
  assert.equal(await page.locator('.compose-line.is-reply .action-title').textContent(), 'Third card')
})

// A reply's notice (runtime_login_expired): one quiet line under the words,
// a button when it has a label; the button sends the message id.
pageTest('notice: one quiet line under the reply, "Sign in again" sends the message id; none while streaming', async (page) => {
  const notice = { id: '2', kind: 'runtime_login_expired', text: 'Your Claude login on Studio Mac expired', label: 'Sign in again' }
  await open(page, { ...COMPOSER, history: [{ id: '1', role: 'user', body: 'Fix it' }, { id: '2', role: 'assistant', body: 'I answered here instead.', notice }, { id: '3', role: 'assistant', body: 'Plain.', notice: { ...notice, id: '3', label: null } }] })
  await page.clock.runFor(600)
  const theirs = page.locator('.compose-line.is-theirs')
  assert.equal(await theirs.nth(0).locator('.notice-text').textContent(), 'Your Claude login on Studio Mac expired')
  assert.equal(await theirs.nth(0).locator('.msg-notice').getAttribute('role'), 'note')
  assert.equal(await theirs.nth(1).locator('.notice-action').count(), 0, 'no label, no button')
  assert.ok(Number(await cs(page, '.notice-text', 'opacity')) < 1, 'quiet')
  await theirs.nth(0).locator('.notice-action').click()
  assert.deepEqual(await calls(page, 'noticeAction'), [['noticeAction', '2']])
  const push = (reply) => page.evaluate(({ c, reply }) => window.__cma.composer({ ...c, sent: { body: 'Fix the build' }, reply }), { c: COMPOSER, reply })
  await push({ id: 's1', body: 'Answering', streaming: true, notice })
  await page.clock.runFor(50)
  assert.equal(await page.locator('.compose-line.is-reply .msg-notice').count(), 0)
  await push({ id: 's1', body: 'Answering here instead.', streaming: false, notice })
  await page.clock.runFor(300)
  assert.equal(await page.locator('.compose-line.is-reply .notice-action').textContent(), 'Sign in again')
})

pageTest('a Manager reply as a voice memo in the island: the audio bubble in place of the words; pending says so', async (page) => {
  const history = [
    { id: '7', role: 'user', body: 'Read me the plan' },
    { id: '8', role: 'assistant', body: 'The launch plan is ready.', voice_memo: { state: 'ready', transcript: 'The launch plan is ready.', reason: '' } },
    { id: '9', role: 'assistant', body: 'And the budget.', voice_memo: { state: 'pending', transcript: '', reason: '' } },
  ]
  await open(page, { ...COMPOSER, history })
  await page.clock.runFor(800)
  const lines = page.locator('[data-role="lines"] .compose-line')
  assert.equal(await lines.nth(1).locator('.voice-memo [data-role="memo-play"]').count(), 1)
  assert.equal(await lines.nth(1).locator('.voice-memo__transcript').evaluate((d) => d.open), false)
  assert.equal(await lines.nth(2).locator('[data-role="memo-status"]').textContent(), 'Making a voice memo…')
  // Drawn again (a push): the same bubble node stays.
  await lines.nth(1).locator('.voice-memo').evaluate((n) => { n.__keep = true })
  await page.evaluate((c) => window.__cma.composer(c), { ...COMPOSER, history })
  assert.equal(await page.locator('[data-role="lines"] .compose-line').nth(1).locator('.voice-memo').evaluate((n) => n.__keep === true), true)
  await page.locator('[data-role="memo-play"]').evaluate((b) => b.click())
  await page.clock.runFor(50)
  assert.deepEqual(await calls(page, 'voiceMemo'), [['voiceMemo', '8']])
})

pageTest('interrupted work in the Manager\'s thread: a row with Resume above the composer; a refusal says why', async (page) => {
  const item = { id: '501', title: 'Draft the Q3 report', worker: null, summary: null, finished_at: null }
  await open(page, { ...COMPOSER, interrupted: [item] })
  await page.clock.runFor(800)
  assert.equal(await page.isVisible('[data-role="interrupted"]'), true)
  assert.equal(await page.textContent('[data-role="interrupted"] .chat-interrupted__line'), 'Interrupted before it finished · Draft the Q3 report')
  const rowBox = await box(page, '[data-role="interrupted"]')
  const formBox = await box(page, '[data-role="composer"]')
  assert.ok(rowBox.y + rowBox.height <= formBox.y + 1, 'above the composer')
  await page.evaluate(() => { window.__cma.resumeResult = { ok: false, error: 'Your computer\'s free time is used up for today.' } })
  await page.locator('[data-role="resume"]').evaluate((b) => b.click())
  await page.clock.runFor(50)
  assert.deepEqual(await calls(page, 'resume'), [['resume', '501']])
  assert.equal(await page.textContent('.chat-interrupted__error'), 'Your computer\'s free time is used up for today.')
  // Main pushes the thread without it once resumed: the row goes.
  await page.evaluate((c) => window.__cma.composer(c), COMPOSER)
  assert.equal(await page.isVisible('[data-role="interrupted"]'), false)
})

pageTest('the recovery card: the line, the note and the buttons that apply; a click disables them, a refusal shows in the row', async (page) => {
  const notice = { id: '2', kind: 'provider_failure', code: 'login_expired', text: 'Your Claude login on claude-9th-local expired.', note: 'Configure My AI answered this one.', compact: false,
    actions: [{ id: 'sign_in', label: 'Sign in again', primary: true }, { id: 'use_cma', label: 'Use Configure My AI', primary: false }] }
  const compact = { ...notice, id: '3', compact: true, text: 'Still signed out of Claude. Configure My AI answered.', note: null, actions: [notice.actions[0]] }
  await open(page, { ...COMPOSER, history: [{ id: '1', role: 'user', body: 'hi' }, { id: '2', role: 'assistant', body: 'Hello! How can I help?', notice }, { id: '3', role: 'assistant', body: 'Sure.', notice: compact }] })
  await page.clock.runFor(600)
  const card = page.locator('.compose-line.is-theirs').nth(0).locator('.msg-notice.is-recovery')
  assert.equal(await card.getAttribute('role'), 'group')
  assert.equal(await card.locator('.notice-text').textContent(), 'Your Claude login on claude-9th-local expired.')
  assert.equal(await card.locator('.notice-note').textContent(), 'Configure My AI answered this one.')
  assert.deepEqual(await card.locator('.notice-action').allTextContents(), ['Sign in again', 'Use Configure My AI'])
  assert.equal(await page.locator('.compose-line.is-theirs').nth(1).locator('.notice-action').count(), 1, 'a repeat: one line, the primary only')
  assert.ok(!(await page.locator('[data-role="lines"]').textContent()).match(/cma-agent|runtimes:login/))
  await page.evaluate(() => { window.__cma.noticeResult = { ok: false, error: 'That didn’t work. Try again.' } })
  await card.locator('[data-action-id="use_cma"]').click()
  await page.clock.runFor(50)
  assert.deepEqual((await calls(page, 'noticeAction')).at(-1), ['noticeAction', '2', 'use_cma'])
  assert.equal(await card.locator('.notice-error').textContent(), 'That didn’t work. Try again.')
  assert.equal(await card.locator('.notice-action:disabled').count(), 0, 'enabled again once main answered')
})

pageTest("the manager's About line sits under its name, and is gone when there is none (parity P9)", async (page) => {
  const about = 'Your coffee shop co-pilot: posts, orders and the weekly numbers'
  await open(page, { ...COMPOSER, manager: { ...COMPOSER.manager, about } })
  await page.clock.runFor(1500)
  const line = page.locator('[data-role="manager-about"]')
  assert.equal(await line.isVisible(), true)
  assert.equal(await line.textContent(), about)
  assert.equal(await cs(page, '[data-role="manager-about"]', 'fontSize'), '13px')
  const name = await box(page, '[data-role="manager-name"]')
  const under = await box(page, '[data-role="manager-about"]')
  assert.ok(under.y >= name.y + name.height - 1, 'under the name, not beside it')
  if (process.env.ISLAND_SHOT) await page.screenshot({ path: process.env.ISLAND_SHOT })

  await page.evaluate((composer) => window.__cma.composer(composer), COMPOSER)
  assert.equal(await line.isVisible(), false)
})
