// Grok Bot incoming AI message feel on the desktop island composer and the
// dock chat (Playwright Chromium, fake clock on the island): a reply taking
// the typing bubble's place settles in over 180ms from translateY(6px)
// scale(.985) while a ghost of the typing bubble lifts and fades over
// 120ms; the entrance never restarts on later renders; reduced motion shows
// the reply in place; the lines glide to the bottom instead of snapping,
// and a reader who scrolled up stays put. Skipped where Playwright (or its
// Chromium) is not installed.

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { pathToFileURL } = require('node:url')

let pw = null
try { pw = require('playwright') } catch {}

const read = (f) => fs.readFileSync(path.join(__dirname, '../src', f), 'utf8')

test('css: the island and dock settle new replies with the 200ms / 180ms Grok Bot curve, and respect reduced motion', () => {
  for (const f of ['island.css', 'widget.css']) {
    const css = read(f)
    assert.match(css, /animation: (?:compose-reply-in|reply-settle-in) 200ms cubic-bezier\(\.22, 1, \.36, 1\) backwards;/, f)
    assert.match(css, /from \{ opacity: 0; transform: translateY\(8px\) scale\(\.985\); \}/, f)
    assert.match(css, /from \{ opacity: 0; transform: translateY\(6px\) scale\(\.985\); \}/, f)
    assert.match(css, /to \{ opacity: 0; transform: translateY\(-4px\); \}/, f)
    assert.match(css, /prefers-reduced-motion: reduce/, f)
    assert.match(css, /data-motion="reduce"/, f)
  }
})

test('js: following a reply glides on animation frames instead of snapping on every tick', () => {
  const island = read('island-view.js')
  const follow = island.slice(island.indexOf('function followStep'), island.indexOf("composeEls.lines.addEventListener('scroll'"))
  assert.match(follow, /requestAnimationFrame\(followStep\)/)
  assert.doesNotMatch(follow, /box\.scrollTop = box\.scrollHeight/)
  assert.match(follow, /dataset\.pinned === 'false'/)
  const widget = read('widget-view.js')
  assert.match(widget, /function followMessages/)
  assert.match(widget, /if \(atBottom\) followMessages\(\{ snap: toBottom \}\)/)
})

const ISLAND_URL = pathToFileURL(path.join(__dirname, '../src/island.html')).href

function stubBridge () {
  const cma = (window.__cma = { calls: [] })
  const on = (name) => (fn) => { cma[name] = fn }
  const call = (name) => (...args) => { cma.calls.push([name, ...args]) }
  window.cmaIsland = {
    ...Object.fromEntries(['ready', 'drag', 'hover', 'activate', 'compose', 'collapse', 'openInApp', 'openApp', 'move', 'reportHitRects', 'reportHeight', 'resetSession', 'openLink', 'openAttachment', 'copy', 'attachment', 'openAction'].map((n) => [n, call(n)])),
    onView: on('view'), onLayout: on('layout'), onAvatarCss: on('css'), onChatCss: on('chatCss'), onComposer: on('composer'),
    send: async () => true, answer: async () => false, decide: async () => false,
  }
}

const VIEW = { idle: true, mode: 'idle', bot: { id: 'manager', name: 'Max', avatar_color: '#231d1b', avatar_shape: 'circle' }, chip: { kind: 'idle', label: 'All quiet' }, badge: 0, detail: '', pending: null }
const PILL = { centre: 260, width: 212, height: 32, edge: 'top', wrap: false, notchWidth: 0, screenX: 900 }
const OPEN = { expanded: true, focused: true, composing: true, draggable: true, dragging: false, snapped: false, pill: PILL }
const COMPOSER = { manager: { id: 'manager', name: 'Max', avatar_color: '#231d1b', avatar_shape: 'circle' }, history: [{ id: '3', role: 'assistant', body: 'The launch plan is ready.' }], sent: null, awaiting: false, reply: null, error: null, fresh: false }

let browser = null
let launchError = null
test.before(async () => { if (pw) { try { browser = await pw.chromium.launch() } catch (err) { launchError = err } } })
test.after(async () => { if (browser) await browser.close() })

const pageTest = (name, fn, { reducedMotion = 'no-preference' } = {}) => test(name, { skip: !pw && 'Playwright is not installed', timeout: 60_000 }, async (t) => {
  if (launchError) return t.skip('Chromium did not launch: ' + launchError.message)
  const context = await browser.newContext({ viewport: { width: 520, height: 320 }, reducedMotion })
  const page = await context.newPage()
  await page.addInitScript(stubBridge)
  await page.clock.install({ time: 0 })
  await page.clock.pauseAt(1000)
  try {
    await page.goto(ISLAND_URL)
    await page.evaluate(({ view, layout, composer }) => { window.__cma.view(view); window.__cma.layout({ ...layout, expanded: false, composing: false, focused: false }); window.__cma.composer(composer); window.__cma.layout(layout) }, { view: VIEW, layout: OPEN, composer: COMPOSER })
    await page.clock.runFor(1500)
    await fn(page)
  } finally { await context.close() }
})

const push = (page, over) => page.evaluate(({ c, over }) => window.__cma.composer({ ...c, ...over }), { c: COMPOSER, over })
const replyAnim = (page) => page.evaluate(() => {
  const el = document.querySelector('.compose-line.is-reply')
  const a = el && el.getAnimations().find((x) => /^compose-reply-/.test(x.animationName))
  if (!a) return null
  const kf = a.effect.getKeyframes()[0]
  return { name: a.animationName, duration: a.effect.getTiming().duration, from: kf.transform, current: a.currentTime }
})

pageTest('island: a reply taking the typing bubble\'s place settles in over 180ms while the typing bubble leaves as a fading ghost', async (page) => {
  await push(page, { sent: { body: 'Show me the plan' }, awaiting: true })
  await page.clock.runFor(100)
  assert.equal(await page.locator('.compose-typing').count(), 1)
  await push(page, { sent: { body: 'Show me the plan' }, awaiting: false, reply: { id: 'r1', body: 'Here is the plan for the week ahead.', streaming: true } })
  await page.clock.runFor(100)
  const a = await replyAnim(page)
  assert.ok(a, 'the reply settles in')
  assert.equal(a.name, 'compose-reply-handoff')
  assert.equal(a.duration, 180)
  assert.match(a.from, /matrix\(0\.985, 0, 0, 0\.985, 0, 6\)|translateY\(6px\)/)
  assert.equal(await page.locator('.compose-typing').count(), 0, 'the typing bubble itself is gone')
  assert.equal(await page.locator('.compose-typing-ghost.is-thinking-exit').count(), 1, 'a ghost of it fades out')
  await page.clock.runFor(60)
  const before = await replyAnim(page)
  await push(page, { sent: { body: 'Show me the plan' }, awaiting: false, reply: { id: 'r1', body: 'Here is the plan for the week ahead. Start with Monday.', streaming: true } })
  const after = await replyAnim(page)
  assert.ok(after && after.current >= before.current, 'entrance carried on (' + (before && before.current) + ' -> ' + (after && after.current) + ')')
  await page.clock.runFor(200)
  assert.equal(await page.locator('.is-thinking-exit').count(), 0, 'the ghost is removed after its 120ms exit')
})

pageTest('island: reduced motion shows the reply in place, with no ghost', async (page) => {
  await push(page, { sent: { body: 'Show me the plan' }, awaiting: true })
  await page.clock.runFor(100)
  await push(page, { sent: { body: 'Show me the plan' }, awaiting: false, reply: { id: 'r1', body: 'Here.', streaming: true } })
  assert.equal(await replyAnim(page), null)
  assert.equal(await page.locator('.is-thinking-exit').count(), 0)
  assert.equal(await page.locator('.compose-line.is-reply').evaluate((el) => getComputedStyle(el).opacity), '1')
}, { reducedMotion: 'reduce' })

pageTest('island: a long reply glides the lines to the bottom over frames; a reader who scrolled up stays put', async (page) => {
  const long = Array.from({ length: 30 }, (_, i) => 'Step ' + (i + 1) + ': do the thing.').join('\n')
  const history = Array.from({ length: 12 }, (_, i) => ({ id: 'h' + i, role: i % 2 ? 'user' : 'assistant', body: 'Earlier message ' + i + ' with some words in it.' }))
  await push(page, { history })
  await page.clock.runFor(1100)
  const box = () => page.$eval('[data-role="lines"]', (el) => ({ top: el.scrollTop, max: el.scrollHeight - el.clientHeight, pinned: el.dataset.pinned }))
  let s = await box()
  assert.ok(s.max > 40, 'the lines overflow')
  await push(page, { history, sent: { body: 'List the steps' }, awaiting: false, reply: { id: 'rL', body: long, streaming: true } })
  const samples = []
  for (let i = 0; i < 60; i++) { await page.clock.runFor(16); samples.push((await box()).top) }
  s = await box()
  assert.ok(s.max - s.top < 2, 'ends at the bottom (' + s.top + ' / ' + s.max + ')')
  const moving = samples.filter((v, i) => i > 0 && v > samples[i - 1] + 0.5).length
  assert.ok(moving >= 2, 'glides over several frames rather than one jump (' + samples.map(Math.round).join(',') + ')')
  await page.$eval('[data-role="lines"]', (el) => { el.scrollTop = 10; el.dispatchEvent(new Event('scroll')) })
  await page.clock.runFor(50)
  await push(page, { history, sent: { body: 'List the steps' }, awaiting: false, reply: { id: 'rL', body: long + '\nStep 31: one more.\nStep 32: another.', streaming: true } })
  for (let i = 0; i < 20; i++) await page.clock.runFor(16)
  assert.ok((await box()).top < 20, 'scrolled up: stays put')
})
