// Link previews in the quick chat (widget) and the island's Manager
// composer, in a real browser (Playwright Chromium) with a stub where the
// preload bridge would be: cards under the words of user and AI bubbles, at
// most three, none for a link in code, a chip for kind "chip", nothing while
// a reply is still being written, and the words never move when a card
// comes. Skipped where Playwright (or its Chromium) is not installed.
// LP_SHOTS=<dir> also saves screenshots (light and dark).

const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const { pathToFileURL } = require('node:url')

let pw = null
try { pw = require('playwright') } catch {}

const WIDGET_URL = pathToFileURL(path.join(__dirname, '../src/widget.html')).href
const ISLAND_URL = pathToFileURL(path.join(__dirname, '../src/island.html')).href
const SHOTS = process.env.LP_SHOTS || null

// Pictures and favicons: https URLs (only those are drawn), served by the
// test (page.route), a square of the colour in the name.
const PNG = (hex) => `https://images.example.net/${hex.slice(1)}.svg`
const SVG = (hex) => `<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128"><rect width="128" height="128" fill="#${hex}"/><circle cx="64" cy="64" r="34" fill="#ffffff" opacity="0.85"/></svg>`
const ANSWERS = {
  'https://github.com/9thdesigns': { status: 200, data: { kind: 'card', url: 'https://github.com/9thdesigns', domain: 'github.com', site_name: 'GitHub', title: '9th Designs', description: 'Product studio based in Chicago, Illinois. We design and build software people love to use.', image: PNG('#24292f'), favicon: PNG('#111') } },
  'https://www.nytimes.com/': { status: 200, data: { kind: 'card', url: 'https://www.nytimes.com/', domain: 'nytimes.com', site_name: 'The New York Times', title: 'The New York Times - Breaking News, US News, World News and Videos', description: 'Live news, investigations, opinion, photos and video by the journalists of The New York Times.', image: PNG('#567'), favicon: PNG('#000') } },
  'https://medium.com/@dave/a-very-long-story-about-link-previews-and-their-chips': { status: 200, data: { kind: 'chip', url: 'https://medium.com/@dave/a-very-long-story-about-link-previews-and-their-chips', domain: 'medium.com', path: '/@dave/a-very-long-story-about-link-previews-and-their-chips', title: 'medium.com', favicon: PNG('#0a0') } },
  'https://nothing.example.org/': { status: 204 },
}

function stubBridge (answers) {
  const cma = (window.__cma = { calls: [], previews: [] })
  const on = (name) => (fn) => { cma[name] = fn }
  const call = (name) => (...args) => { cma.calls.push([name, ...args]) }
  const linkPreview = async (url) => { cma.previews.push(url); return answers[url] || { status: 204 } }
  window.cmaWidget = {
    ...Object.fromEntries(['ready', 'drag', 'open', 'collapse', 'contextMenu', 'picker', 'workspaceMenu', 'pin', 'openInApp', 'openLink', 'openAttachment', 'copy', 'openAction'].map((n) => [n, call(n)])),
    onState: on('state'),
    onLayout: on('layout'),
    onConversation: on('conversation'),
    onAvatarCss: on('css'),
    reportHitRects () {},
    sendMessage: async () => null,
    answer: async () => null,
    decide: async () => null,
    linkPreview,
  }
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
    linkPreview,
  }
}

const BOT = { id: 'bot-1', name: 'Ada', avatar_color: '#f2c94c', avatar_shape: 'circle', mood: 'idle', waiting: null, needs_count: 0, label: 'Idle', paused: false, isManager: false }
const at = (i) => new Date(Date.UTC(2026, 11, 14, 9, i)).toISOString()
const USER_TEXT = 'Have a look at https://github.com/9thdesigns'
const AI_TEXT = 'Sure — here are the links:\n\n- https://github.com/9thdesigns\n- https://www.nytimes.com\n- https://medium.com/@dave/a-very-long-story-about-link-previews-and-their-chips\n- https://nothing.example.org/\n\n```\ncurl https://api.github.com/users/9thdesigns\n```\n\nAlso `https://code.example.org/inline` and our own https://configuremyai.com/chats/1.'
const convo = (messages) => ({ bot_id: 'bot-1', history: true, pending: null, messages })

let browser = null
let launchError = null
test.before(async () => {
  if (!pw) return
  try { browser = await pw.chromium.launch() } catch (err) { launchError = err }
})
test.after(async () => { if (browser) await browser.close() })

const pageTest = (name, fn) => test(name, { skip: !pw && 'Playwright is not installed', timeout: 60_000 }, async (t) => {
  if (launchError) return t.skip(`Chromium did not launch: ${launchError.message}`)
  for (const colorScheme of SHOTS ? ['light', 'dark'] : ['light']) {
    const context = await browser.newContext({ viewport: { width: 520, height: 720 }, colorScheme, deviceScaleFactor: SHOTS ? 2 : 1 })
    await context.route(/^https:\/\/images\.example\.net\//, (route) => route.fulfill({ contentType: 'image/svg+xml', body: SVG(/([0-9a-f]+)\.svg$/.exec(route.request().url())[1]) }))
    const page = await context.newPage()
    await page.addInitScript(stubBridge, ANSWERS)
    try {
      await fn(page, colorScheme)
    } finally {
      await context.close()
    }
  }
})

async function openWidget (page, bot, conversation) {
  await page.goto(WIDGET_URL)
  await page.evaluate((bot) => {
    window.__cma.state({ bots: [bot], candidates: [], focused_bot_id: bot.id, dock_full: false, max_pinned: 12, workspace: null })
    window.__cma.layout({ expanded: true, mode: 'chat', botId: bot.id, dockTop: 0, popoverTop: 0, popoverHeight: 680, side: 'right', draggable: true })
  }, bot)
  await page.evaluate((c) => window.__cma.conversation(c), conversation)
}

const cardsIn = (page, sel) => page.$$eval(`${sel} + .link-previews .link-preview`, (nodes) => nodes.map((n) => ({ chip: n.classList.contains('link-preview--chip'), text: n.textContent, href: n.getAttribute('href') })))

pageTest('widget: cards under user and AI bubbles; 3 at most; none for code, inline code or our own links; a chip for kind "chip"', async (page, scheme) => {
  await openWidget(page, BOT, convo([
    { id: 'm1', role: 'user', body: USER_TEXT, created_at: at(1) },
    { id: 'm2', role: 'assistant', body: AI_TEXT, created_at: at(2) },
  ]))
  await page.evaluate(() => document.getAnimations().forEach((a) => a.finish()))
  const before = await page.$eval('[data-message-id="m2"]', (row) => [...row.querySelectorAll('.md-p, .md-list')].map((n) => n.getBoundingClientRect().top - row.getBoundingClientRect().top))
  await page.waitForSelector('[data-message-id="m2"] + .link-previews .link-preview.is-in')
  await page.waitForSelector('[data-message-id="m1"] + .link-previews .link-preview.is-in')
  const user = await cardsIn(page, '[data-message-id="m1"]')
  const ai = await cardsIn(page, '[data-message-id="m2"]')
  assert.equal(user.length, 1)
  assert.match(user[0].text, /GitHub · github\.com9th Designs/)
  assert.deepEqual(ai.map((c) => c.href), ['https://github.com/9thdesigns', 'https://www.nytimes.com/', 'https://medium.com/@dave/a-very-long-story-about-link-previews-and-their-chips'], 'the 4th link (and a 204) is past the limit')
  assert.deepEqual(ai.map((c) => c.chip), [false, false, true])
  assert.equal(await page.$$eval('[data-message-id="m2"] + .link-previews .link-preview--has-image .link-preview__thumb', (n) => n.length), 2, 'the thumbnails')
  const asked = await page.evaluate(() => window.__cma.previews)
  assert.ok(!asked.some((u) => /api\.github|code\.example|configuremyai|nothing\.example/.test(u)), `asked only for previewable links: ${asked}`)
  assert.equal(new Set(asked).size, asked.length, 'each URL asked once (page-lifetime cache)')
  const after = await page.$eval('[data-message-id="m2"]', (row) => [...row.querySelectorAll('.md-p, .md-list')].map((n) => n.getBoundingClientRect().top - row.getBoundingClientRect().top))
  assert.deepEqual(after, before, 'the words in the bubble did not move: the cards go below them')
  // The whole card is the link, opened by the shell.
  await page.click('[data-message-id="m1"] + .link-previews .link-preview')
  assert.deepEqual(await page.evaluate(() => window.__cma.calls.filter((c) => c[0] === 'openLink')), [['openLink', 'https://github.com/9thdesigns']])
  if (SHOTS) {
    await page.$eval('[data-role="messages"]', (n) => { n.scrollTop = 0 })
    await page.screenshot({ path: path.join(SHOTS, `widget-${scheme}-user.png`) })
    await page.$eval('[data-role="messages"]', (n) => { n.scrollTop = n.scrollHeight })
    await page.screenshot({ path: path.join(SHOTS, `widget-${scheme}-reply.png`) })
  }
})

pageTest('widget: a reply still being written gets no card until the bot is done; a repaint restores cards without a fade', async (page) => {
  const messages = [{ id: 'm1', role: 'user', body: 'Share the NYT link', created_at: at(1) }, { id: 'm2', role: 'assistant', body: 'Here: https://www.nytimes.com', created_at: at(2) }]
  await openWidget(page, { ...BOT, mood: 'working' }, convo(messages))
  await page.waitForTimeout(900)
  assert.equal(await page.$$eval('[data-message-id="m2"] + .link-previews .link-preview', (n) => n.length), 0)
  assert.deepEqual(await page.evaluate(() => window.__cma.previews), [], 'not even asked while streaming')
  await page.evaluate((bot) => window.__cma.state({ bots: [bot], candidates: [], focused_bot_id: bot.id, dock_full: false, max_pinned: 12, workspace: null }), BOT)
  await page.evaluate((c) => window.__cma.conversation(c), convo(messages))
  await page.waitForSelector('[data-message-id="m2"] + .link-previews .link-preview.is-in')
  // The same reply, edited: its card stays as it is (same links); no fetch.
  await page.$eval('[data-message-id="m2"] + .link-previews', (n) => { n.__tag = 1 })
  await page.evaluate((c) => window.__cma.conversation(c), convo([messages[0], { ...messages[1], body: 'Here you go: https://www.nytimes.com' }]))
  assert.equal(await page.$eval('[data-message-id="m2"] + .link-previews', (n) => n.__tag), 1, 'the same cards, untouched')
  assert.equal((await page.evaluate(() => window.__cma.previews)).length, 1)
})

const ISLAND_OPEN = { expanded: true, focused: true, composing: true, draggable: true, dragging: false, snapped: false, pill: { centre: 260, width: 212, height: 32, edge: 'top', wrap: false, notchWidth: 0, screenX: 900 } }
const MANAGER = { id: 'manager', name: 'Max', avatar_color: '#231d1b', avatar_shape: 'circle' }

pageTest('island: cards under the Manager thread, both sides; a streaming reply waits until it settles', async (page, scheme) => {
  await page.goto(ISLAND_URL)
  const composer = (reply) => ({ manager: MANAGER, history: [{ id: '1', role: 'user', body: USER_TEXT }, { id: '2', role: 'assistant', body: AI_TEXT }], sent: { body: 'And the NYT?' }, awaiting: false, reply, error: null, fresh: false })
  await page.evaluate(({ layout, c }) => {
    window.__cma.view({ idle: true, mode: 'idle', bot: { id: 'manager', name: 'Max', avatar_color: '#231d1b', avatar_shape: 'circle' }, chip: { kind: 'idle', label: 'All quiet' }, badge: 0, detail: '', pending: null })
    window.__cma.composer(c)
    window.__cma.layout(layout)
  }, { layout: ISLAND_OPEN, c: composer({ id: 'r1', body: 'Here: https://www.nytimes.com', streaming: true }) })
  await page.waitForSelector('.compose-line.is-theirs + .link-previews .link-preview.is-in')
  await page.waitForSelector('.compose-line.is-mine + .link-previews .link-preview.is-in')
  assert.equal(await page.$$eval('.compose-line.is-theirs + .link-previews .link-preview', (n) => n.length), 3)
  assert.equal(await page.$$eval('.compose-line.is-mine + .link-previews .link-preview', (n) => n.length), 1)
  assert.equal(await page.$$eval('.compose-line.is-reply + .link-previews .link-preview', (n) => n.length), 0, 'the streaming reply has none')
  // It settles: its card comes (NYT is known already: at once).
  await page.evaluate((c) => window.__cma.composer(c), composer({ id: 'r1', body: 'Here: https://www.nytimes.com', streaming: false }))
  await page.waitForSelector('.compose-line.is-reply + .link-previews .link-preview')
  // A redraw of the thread keeps every card (from the cache, no fetch).
  const asked = (await page.evaluate(() => window.__cma.previews)).length
  await page.evaluate((c) => window.__cma.composer(c), composer({ id: 'r1', body: 'Here: https://www.nytimes.com', streaming: false }))
  assert.equal(await page.$$eval('.compose-lines .link-preview', (n) => n.length), 5)
  assert.equal((await page.evaluate(() => window.__cma.previews)).length, asked)
  if (SHOTS) {
    await page.waitForTimeout(400)
    await page.screenshot({ path: path.join(SHOTS, `island-${scheme}-latest.png`) })
    await page.$eval('[data-role="compose-lines"], .compose-lines', (n) => { n.scrollTop = 0; n.dataset.pinned = '' })
    await page.screenshot({ path: path.join(SHOTS, `island-${scheme}-thread.png`) })
  }
})
