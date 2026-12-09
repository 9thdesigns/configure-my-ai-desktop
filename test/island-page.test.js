// The island page in a real browser (Playwright Chromium), with a stub where
// the preload bridge would be: the pill drawn where main says, square on
// the edge it hangs from and round away from it, its concave shoulders, the
// ears round a notch, the grabber on hover (and while dragging), the hit
// rects it reports, the magnet's settle, Alt + arrows, and reduced motion.
// Animations run on Playwright's fake clock. Skipped where Playwright (or
// its Chromium) is not installed.

const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const { pathToFileURL } = require('node:url')

let pw = null
try { pw = require('playwright') } catch {}

const ISLAND_URL = pathToFileURL(path.join(__dirname, '../src/island.html')).href

function stubBridge () {
  const cma = (window.__cma = { calls: [] })
  const on = (name) => (fn) => { cma[name] = fn }
  const call = (name) => (...args) => { cma.calls.push([name, ...args]) }
  window.cmaIsland = {
    ...Object.fromEntries(['ready', 'drag', 'hover', 'activate', 'collapse', 'openInApp', 'openApp', 'move', 'reportHitRects', 'reportHeight', 'haptic'].map((n) => [n, call(n)])),
    onView: on('view'),
    onLayout: on('layout'),
    onAvatarCss: on('css'),
    answer: async () => false,
    decide: async (input) => { cma.calls.push(['decide', input]); return true },
  }
}

const VIEW = { idle: false, bot: { id: 'manager', name: 'Max', avatar_color: '#231d1b', avatar_shape: 'circle' }, chip: { kind: 'working', label: 'Working…' }, detail: '', pending: null }
const pill = (over = {}) => ({ centre: 200, width: 212, height: 32, edge: 'top', wrap: false, notchWidth: 0, screenX: 900, ...over })

let browser = null
let launchError = null
test.before(async () => {
  if (!pw) return
  try { browser = await pw.chromium.launch() } catch (err) { launchError = err }
})
test.after(async () => { if (browser) await browser.close() })

const pageTest = (name, fn, { reducedMotion = 'no-preference' } = {}) => test(name, { skip: !pw && 'Playwright is not installed', timeout: 60_000 }, async (t) => {
  if (launchError) return t.skip(`Chromium did not launch: ${launchError.message}`)
  const context = await browser.newContext({ viewport: { width: 400, height: 60 }, reducedMotion })
  const page = await context.newPage()
  await page.addInitScript(stubBridge)
  // Time stands still unless the test moves it: every spring frame is the
  // test's to run (page.clock fakes requestAnimationFrame too).
  await page.clock.install({ time: 0 })
  await page.clock.pauseAt(1000)
  try {
    await page.goto(ISLAND_URL)
    await page.evaluate((view) => window.__cma.view(view), VIEW)
    await fn(page)
  } finally {
    await context.close()
  }
})

const layout = (page, over = {}) => page.evaluate((l) => window.__cma.layout(l), { expanded: false, focused: false, draggable: true, dragging: false, snapped: false, pill: pill(), ...over })
const box = (page, sel) => page.locator(sel).boundingBox()
const style = (page, sel, prop) => page.locator(sel).evaluate((el, prop) => getComputedStyle(el)[prop], prop)
const settle = async (page, ms = 600) => { await page.clock.runFor(ms) }

pageTest('top edge: flush to the top, centred where main says, square on top and round below, shoulders up there', async (page) => {
  await layout(page)
  await settle(page)
  const b = await box(page, '#island')
  assert.equal(b.y, 0)
  assert.equal(Math.round(b.x + b.width / 2), 200)
  assert.equal(Math.round(b.width), 212)
  assert.equal(Math.round(b.height), 32)
  assert.equal(await style(page, '.island-clip', 'borderRadius'), '0px 0px 16px 16px')
  const left = await box(page, '.shoulder-start')
  assert.deepEqual([Math.round(left.x + left.width), left.y, left.width], [Math.round(b.x), 0, 6], 'the left shoulder flares from the top edge')
  assert.match(await style(page, '.shoulder-start', 'backgroundImage'), /radial-gradient\(circle at 0(px|%) 100%/)
})

pageTest('bottom edge: flush to the bottom, round on top, shoulders at the bottom', async (page) => {
  await layout(page, { pill: pill({ edge: 'bottom' }) })
  await settle(page)
  const b = await box(page, '#island')
  assert.equal(Math.round(b.y + b.height), 60)
  assert.equal(await style(page, '.island-clip', 'borderRadius'), '16px 16px 0px 0px')
  const s = await box(page, '.shoulder-end')
  assert.equal(Math.round(s.y + s.height), 60)
})

pageTest('round the notch: as tall as the notch, the avatar and the state in the ears, the name kept for the label', async (page) => {
  await layout(page, { pill: pill({ wrap: true, width: 268, height: 37, notchWidth: 185 }) })
  await settle(page)
  const b = await box(page, '#island')
  assert.deepEqual([Math.round(b.width), Math.round(b.height)], [268, 37])
  assert.equal(await page.locator('.island-name').isVisible(), false)
  const avatar = await box(page, '[data-role="avatar"]')
  const chip = await box(page, '.chip')
  const notchLeft = b.x + (b.width - 185) / 2
  assert.ok(avatar.x + avatar.width <= notchLeft, 'the avatar is left of the notch')
  assert.ok(chip.x >= notchLeft + 185, 'the state is right of it')
  assert.deepEqual([chip.width, chip.height], [8, 8], 'as an 8px dot')
  assert.equal(await page.locator('[data-role="bar"]').getAttribute('aria-label'), 'Max: Working…')
  assert.equal(await style(page, '.island-clip', 'borderRadius'), '0px 0px 14px 14px')
})

pageTest('hover: the grabber fades in 6px from the far side as the pill grows 8px; dragging widens it to 36', async (page) => {
  await layout(page)
  await settle(page)
  assert.equal(await style(page, '.grabber', 'opacity'), '0')
  await page.hover('[data-role="bar"]')
  await settle(page, 120)
  assert.ok(Number(await style(page, '.grabber', 'opacity')) >= 0.8, 'mostly in after 120ms')
  await settle(page, 600)
  assert.equal(await style(page, '.grabber', 'opacity'), '1')
  const b = await box(page, '#island')
  assert.equal(Math.round(b.height), 40, '32 + 8')
  const g = await box(page, '.grabber')
  assert.deepEqual([g.width, g.height], [28, 4])
  assert.equal(Math.round(b.y + b.height - (g.y + g.height)), 6)
  assert.equal(Math.round(g.x + g.width / 2), 200)
  assert.deepEqual((await page.evaluate(() => window.__cma.calls.filter((c) => c[0] === 'hover'))).at(-1), ['hover', true])
  // A real press-and-move (drag-gesture.js: 4px after 90ms) starts a drag.
  const bar = await box(page, '[data-role="bar"]')
  await page.mouse.move(bar.x + 30, bar.y + 10)
  await page.mouse.down()
  await page.clock.runFor(120)
  await page.mouse.move(bar.x + 60, bar.y + 10)
  await settle(page, 1500)
  assert.equal(await page.evaluate(() => document.documentElement.hasAttribute('data-dragging')), true)
  assert.equal(Math.round((await box(page, '.grabber')).width), 36)
  await page.mouse.up()
})

pageTest('the bar reports where it takes the mouse, a few px round the pill', async (page) => {
  await layout(page)
  await settle(page)
  const rects = (await page.evaluate(() => window.__cma.calls.filter((c) => c[0] === 'reportHitRects'))).at(-1)[1]
  assert.equal(rects.length, 1)
  const b = await box(page, '#island')
  assert.ok(rects[0].x <= b.x - 6 && rects[0].x + rects[0].width >= b.x + b.width + 6, 'covers the shoulders')
})

pageTest('the magnet: the pill is drawn where the pointer had it and springs home', async (page) => {
  await layout(page, { dragging: true, pill: pill({ screenX: 880 }) })
  await settle(page)
  // Caught: main moved the window 20px; the pill starts 20px off and settles.
  await layout(page, { dragging: true, snapped: true, pill: pill({ screenX: 900 }) })
  const start = await box(page, '#island')
  assert.equal(Math.round(start.x + start.width / 2), 180, 'where it was')
  await settle(page, 800)
  const end = await box(page, '#island')
  assert.equal(Math.round(end.x + end.width / 2), 200, 'home')
})

pageTest('Alt + arrows on the focused bar ask main to move it', async (page) => {
  await layout(page)
  await page.focus('[data-role="bar"]')
  await page.keyboard.press('Alt+ArrowLeft')
  await page.keyboard.press('Alt+ArrowDown')
  await page.keyboard.press('ArrowLeft')
  await settle(page, 800)
  const moves = await page.evaluate(() => window.__cma.calls.filter((c) => c[0] === 'move').map((c) => c[1]))
  assert.deepEqual(moves, [{ step: -1 }, { edge: 'bottom' }])
  assert.equal(await style(page, '.grabber', 'opacity'), '1', 'focus shows the grabber, no hover needed')
  assert.equal(await style(page, '[data-role="bar"]', 'outlineWidth'), '2px')
})

pageTest('reduced motion: the magnet jumps, nothing springs', async (page) => {
  await layout(page, { dragging: true, pill: pill({ screenX: 880 }) })
  await layout(page, { dragging: true, snapped: true, pill: pill({ screenX: 900 }) })
  const b = await box(page, '#island')
  assert.equal(Math.round(b.x + b.width / 2), 200, 'already home')
  assert.equal(await style(page, '#island', 'transitionDuration'), '0s')
}, { reducedMotion: 'reduce' })

pageTest('the island is a polite live region; the page cannot drag when main says so', async (page) => {
  assert.equal(await page.locator('#island').getAttribute('aria-live'), 'polite')
  await layout(page, { draggable: false })
  await page.hover('[data-role="bar"]')
  await settle(page, 300)
  assert.equal(await style(page, '.grabber', 'display'), 'none')
})

pageTest('haptics: reaching the grabber (once it shows) asks for one tick, leaving rests it', async (page) => {
  await layout(page)
  await settle(page)
  await page.hover('[data-role="bar"]', { position: { x: 30, y: 10 } })
  await settle(page, 600)
  assert.deepEqual(await page.evaluate(() => window.__cma.calls.filter((c) => c[0] === 'haptic')), [], 'not near the grabber yet')
  const g = await box(page, '.grabber')
  await page.mouse.move(g.x + g.width / 2, g.y + 1)
  await page.mouse.move(g.x + g.width / 2 + 2, g.y + 1)
  await page.mouse.move(g.x - 60, g.y - 12)
  assert.deepEqual(await page.evaluate(() => window.__cma.calls.filter((c) => c[0] === 'haptic')), [['haptic', 'hover', 'grabber'], ['haptic', 'leave', 'grabber']])
})

// The avatar's new-message dot: 8px, no digits (the count is said in the
// label), a 2px ring in the pill's fill, on the corner outside the face so
// it clips the avatar by 2px at most; green for something new, red for a
// failure or anything waiting on the user; working shows no dot.
const dotLook = (page) => page.evaluate(() => {
  document.getAnimations().forEach((a) => { if (a.effect.getComputedTiming().endTime !== Infinity) a.finish() })
  const j = document.querySelector('[data-role="badge"] .jelly')
  const pill = j && j.querySelector('.jelly-pill')
  const s = pill && getComputedStyle(pill)
  const r = pill && pill.getBoundingClientRect()
  const a = document.querySelector('[data-role="avatar"]').getBoundingClientRect()
  // How far the dot reaches into the round face.
  const R = a.width / 2
  const into = r ? R + r.width / 2 - Math.hypot(r.x + r.width / 2 - (a.x + R), r.y + r.height / 2 - (a.y + a.height / 2)) : 0
  return {
    kind: j && j.dataset.kind,
    shown: Boolean(s && s.display !== 'none'),
    w: pill && pill.offsetWidth, h: pill && pill.offsetHeight, text: j ? j.textContent : '', bg: s && s.backgroundColor, img: s && s.backgroundImage, ring: s && s.boxShadow, into,
  }
})

pageTest('the avatar\'s dot: 8px, no digits, green for new, red for failed or waiting on you, none while working', async (page) => {
  await layout(page)
  const GREEN = 'rgb(48, 209, 88)'
  const RED = 'rgb(255, 69, 58)'
  const cases = [
    [{ mode: 'message', chip: { kind: 'responded', label: 'New message' }, badge: 3 }, GREEN],
    [{ mode: 'idle', chip: { kind: 'open', label: 'Chatting' }, badge: 2 }, GREEN],
    [{ mode: 'message', chip: { kind: 'failed', label: 'Failed' }, badge: 1 }, RED],
    [{ mode: 'question', chip: { kind: 'question', label: 'Questions' }, badge: 2 }, RED],
    [{ mode: 'question', chip: { kind: 'waiting', label: 'Waiting on you' }, badge: 0 }, RED],
    [{ mode: 'approval', chip: { kind: 'approval', label: 'Needs approval' }, badge: 1 }, RED],
  ]
  let first = true
  for (const [over, colour] of cases) {
    await page.evaluate((view) => window.__cma.view(view), { ...VIEW, ...over })
    if (first) {
      first = false
      const ins = await page.evaluate(() => document.getAnimations().filter((a) => a.effect.target.matches('[data-role="badge"] .jelly-pill')).map((a) => a.effect.getKeyframes().map((k) => k.transform)))
      assert.deepEqual(ins, [['scale(0.7)', 'scale(1)']], "the dot comes in with the jelly badge's scale .7 → 1")
    }
    await settle(page)
    const d = await dotLook(page)
    const what = `${over.mode}/${over.chip.kind}`
    assert.equal(d.shown, true, `${what}: a dot`)
    assert.deepEqual([d.w, d.h], [8, 8], `${what}: 8px`)
    assert.equal(d.text, '', `${what}: no digits`)
    assert.equal(d.bg, colour, what)
    assert.equal(d.img, 'none', `${what}: flat, no gradient`)
    assert.match(d.ring, /0px 0px 0px 2px$/, `${what}: a 2px ring`)
    assert.ok(d.into <= 2, `${what}: clips the face by 2px at most (${d.into.toFixed(2)})`)
  }
  assert.match(await page.locator('[data-role="bar"]').getAttribute('aria-label'), /1 needs you$/, 'the count, said in the label')
  await page.evaluate((view) => window.__cma.view(view), { ...VIEW, mode: 'working', badge: 0 })
  await settle(page)
  await dotLook(page) // plays the dot out; it hides once that has finished
  assert.equal((await dotLook(page)).shown, false, 'working: no dot (the face works instead)')
})

pageTest('the active row: the dock\'s other active faces after the lead, each with the dock\'s badge, and +N', async (page) => {
  await layout(page)
  await settle(page)
  const face = (id, name, over = {}) => ({ id, name, avatar_color: '#30a46c', avatar_shape: 'circle', mood: 'idle', waiting: null, needs_count: 0, paused: false, working: false, unread: 0, open: false, ...over })
  await page.evaluate((view) => window.__cma.view(view), { ...VIEW, stack: { faces: [face('ada', 'Ada', { mood: 'working', working: true }), face('lin', 'Lin', { mood: 'responded', needs_count: 3, unread: 3 })], more: 2 } })
  const row = await page.evaluate(() => {
    const faces = [...document.querySelectorAll('.stack .stack-face')]
    return {
      ids: faces.map((f) => f.dataset.botId),
      working: faces.map((f) => f.dataset.working),
      dots: faces.map((f) => Boolean(f.querySelector('.jelly[data-working]'))),
      glyph: faces[1].querySelector('.jelly-glyph')?.textContent,
      dot: (() => { const p = faces[1].querySelector('.jelly-pill'); return [p.offsetWidth, getComputedStyle(p).backgroundColor] })(),
      more: document.querySelector('.stack-more')?.textContent,
      stacked: document.getElementById('island').hasAttribute('data-stacked'),
      label: document.querySelector('[data-role="bar"]').getAttribute('aria-label'),
      overlap: faces[0].offsetLeft < document.querySelector('[data-role="avatar-wrap"]').offsetLeft + document.querySelector('[data-role="avatar-wrap"]').offsetWidth,
    }
  })
  assert.deepEqual(row.ids, ['ada', 'lin'])
  assert.deepEqual(row.working, ['true', 'false'])
  assert.deepEqual(row.dots, [true, false], 'the working dots, as on the dock seat')
  assert.equal(row.glyph, '', 'a dot, no digits (the count is in the label)')
  assert.deepEqual(row.dot, [6, 'rgb(48, 209, 88)'], 'a 6px green dot: the lead\'s stays loudest')
  assert.equal(row.more, '+2')
  assert.equal(row.stacked, true)
  assert.equal(row.overlap, false, 'clear of the lead and its badge')
  assert.match(row.label, /and Ada, Lin and 2 more active$/)
  await settle(page)
  const wide = await page.evaluate(() => ({ w: parseFloat(getComputedStyle(document.getElementById('island')).getPropertyValue('--w')), row: document.querySelector('.stack').offsetWidth }))
  assert.equal(wide.w, 212 + wide.row + 2, 'the compact pill widens by the row, so the name keeps its room')
  // Nobody else: the row goes.
  await page.evaluate((view) => window.__cma.view(view), { ...VIEW, stack: { faces: [], more: 0 } })
  assert.equal(await page.evaluate(() => document.querySelector('.stack').hidden), true)
  assert.equal(await page.evaluate(() => document.getElementById('island').hasAttribute('data-stacked')), false)
  await settle(page)
  assert.equal(await page.evaluate(() => getComputedStyle(document.getElementById('island')).getPropertyValue('--w').trim()), '212px')
})

pageTest('the approval card: "Always allow" before Approve when offered, and it sends that decision', async (page) => {
  const pending = { id: 'run-7', kind: 'approval', prompt: 'Run the briefing?', detail: '', options: [], actionable: true, always_allow: true, always_allow_label: 'Always allow for Research bot' }
  await page.setViewportSize({ width: 460, height: 260 })
  await page.evaluate((view) => window.__cma.view(view), { ...VIEW, mode: 'approval', chip: { kind: 'approval', label: 'Needs approval' }, pending })
  await layout(page, { expanded: true, focused: true })
  await settle(page)
  const labels = await page.$$eval('[data-role="always-allow"]', (b) => b.map((n) => n.textContent))
  assert.deepEqual(labels, ['Always allow for Research bot'])
  const row = await page.locator('[data-role="always-allow"]').evaluate((b) => [...b.parentElement.children].map((n) => n.textContent))
  assert.deepEqual(row.slice(-3), ['Decline', 'Always allow for Research bot', 'Approve'])
  await page.locator('[data-role="always-allow"]').evaluate((b) => b.click())
  assert.deepEqual(await page.evaluate(() => window.__cma.calls.filter((c) => c[0] === 'decide')), [['decide', { bot_id: 'manager', pending_id: 'run-7', decision: 'always_allow' }]])
})

pageTest('the approval card is drawn again when "Always allow" arrives after it (the island learns it from the Manager\'s thread)', async (page) => {
  const pending = { id: 'run-7', kind: 'approval', prompt: 'Run the research?', detail: '', options: [], actionable: true }
  await page.setViewportSize({ width: 460, height: 260 })
  await page.evaluate((view) => window.__cma.view(view), { ...VIEW, mode: 'approval', chip: { kind: 'approval', label: 'Needs approval' }, pending })
  await layout(page, { expanded: true, focused: true })
  await settle(page)
  assert.equal(await page.locator('[data-role="always-allow"]').count(), 0)
  await page.evaluate((view) => window.__cma.view(view), { ...VIEW, mode: 'approval', chip: { kind: 'approval', label: 'Needs approval' }, pending: { ...pending, always_allow: true, always_allow_label: 'Always allow' } })
  await settle(page)
  assert.equal(await page.locator('[data-role="always-allow"]').count(), 1, 'drawn again with the button')
})
