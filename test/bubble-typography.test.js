// Bubble typography in quick chat and the island (the chat bubble
// typography spec, item 3): the bundled Inter answers to both "Inter" and
// the web's "Inter Variable", so the bubble keeps the bundled face after the
// web app's token sheet is adopted; 15/24 bubble text with the typing bubble
// still 36px; 14px between paragraphs (12px under 480px wide), 4px between
// list items, code at 1.5. The page checks are skipped where Playwright (or
// its Chromium) is not installed.

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { pathToFileURL } = require('node:url')

const read = (f) => fs.readFileSync(path.join(__dirname, '../src', f), 'utf8')
const strip = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '')

test('widget.css and island.css: the bundled Inter under both names, the system stack for chat, 24px bubble line, 22px typing line', () => {
  for (const name of ['widget.css', 'island.css']) {
    const css = strip(read(name))
    const faces = [...css.matchAll(/@font-face\s*\{([^}]*)\}/g)].map((m) => m[1])
    for (const family of ['Inter', 'Inter Variable']) {
      const face = faces.find((f) => new RegExp(`font-family:\\s*"${family}";`).test(f))
      assert.ok(face, `${name}: a "${family}" face`)
      assert.match(face, /src: url\("assets\/fonts\/Inter-latin-wght\.woff2"\)/, `${name}: "${family}" is the bundled file`)
      assert.match(face, /font-display: swap/, `${name}: "${family}" swaps`)
    }
    // Grok Bot's system face (t771u), the same stack web #2434 gives --bubble-font-family.
    assert.match(css, /--chat-font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;/, `${name}: the family is the system stack`)
    assert.doesNotMatch(css, /--chat-font-family:[^;]*Inter/, `${name}: the family does not start with Inter`)
    assert.match(css, /--bubble-leading: 24px;/, `${name}: 24px bubble line`)
    assert.match(css, /--bubble-font: 15px;/, `${name}: 15px unchanged`)
    assert.match(css, /--typing-line-height: 22px;/, `${name}: the typing line stays 22px`)
    assert.match(css, /typing::before \{ content: ""; height: var\(--typing-line-height, 22px\);/, `${name}: the typing strut`)
  }
})

test('chat-rich.css: 14px paragraphs (12px under 480px), 4px list items, code at 1.5 in monospace', () => {
  const css = strip(read('chat-rich.css'))
  assert.match(css, /:root \{\s*--bubble-paragraph-gap: 14px;\s*--bubble-list-gap: 4px;/)
  assert.match(css, /@media \(max-width: 479\.98px\) \{\s*:root \{ --bubble-paragraph-gap: 12px; \}\s*\}/)
  assert.match(css, /\.is-md \.md-p, \.is-md \.md-h \{ margin: 0 0 var\(--bubble-paragraph-gap\); \}/)
  assert.match(css, /\.is-md \.md-list \{ margin: 0 0 var\(--bubble-paragraph-gap\);/)
  assert.match(css, /\.is-md \.md-list li \+ li \{ margin-top: var\(--bubble-list-gap\); \}/)
  const pre = css.match(/\.md-pre \{([^}]*)\}/)[1]
  assert.match(pre, /line-height: 1\.5;/)
  assert.match(pre, /font-family: ui-monospace/)
})

let pw = null
try { pw = require('playwright') } catch {}

const WIDGET_URL = pathToFileURL(path.join(__dirname, '../src/widget.html')).href
// What the web app's token sheet sets today: Grok Bot's system stack (web #2434).
const WEB_SHEET = ":root { --chat-font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; }"
const REPLY = 'One.\n\nTwo.\n\n- a\n- b\n- c\n\n```\nx\ny\n```'

function stubBridge () {
  const cma = (window.__cma = {})
  const on = (name) => (fn) => { cma[name] = fn }
  const noop = () => {}
  window.cmaWidget = {
    ...Object.fromEntries(['ready', 'drag', 'open', 'collapse', 'contextMenu', 'picker', 'workspaceMenu', 'pin', 'openInApp', 'reportHitRects'].map((n) => [n, noop])),
    onState: on('state'), onLayout: on('layout'), onConversation: on('conversation'), onAvatarCss: on('css'), onChatCss: on('chatCss'),
    sendMessage: () => new Promise(() => {}), answer: async () => null, decide: async () => null,
  }
}

let browser = null
let launchError = null
test.before(async () => {
  if (!pw) return
  try { browser = await pw.chromium.launch() } catch (err) { launchError = err }
})
test.after(async () => { if (browser) await browser.close() })

async function widget (width) {
  const context = await browser.newContext({ viewport: { width, height: 640 } })
  const page = await context.newPage()
  await page.addInitScript(stubBridge)
  await page.goto(WIDGET_URL)
  await page.evaluate(({ reply, sheet }) => {
    const bot = { id: 'b', name: 'Ada', avatar_color: '#f2c94c', avatar_shape: 'circle', mood: 'working', waiting: null, needs_count: 0, label: '', paused: false, isManager: false }
    window.__cma.state({ bots: [bot], candidates: [], focused_bot_id: 'b', dock_full: false, max_pinned: 12, workspace: null })
    window.__cma.layout({ expanded: true, mode: 'chat', botId: 'b', dockTop: 0, popoverTop: 0, popoverHeight: 600, side: 'right', draggable: true })
    const at = new Date().toISOString()
    window.__cma.conversation({ bot_id: 'b', history: true, pending: null, messages: [{ id: 'u', role: 'user', body: 'Hi', created_at: at }, { id: 'r', role: 'assistant', body: reply, created_at: at }] })
    window.__cma.chatCss({ url: 'x', css: sheet })
  }, { reply: REPLY, sheet: WEB_SHEET })
  await page.evaluate(async () => { await document.fonts.ready; document.getAnimations().forEach((a) => { if (a.effect.getComputedTiming().endTime !== Infinity) a.finish() }) })
  return { page, context }
}

const pageTest = (name, fn) => test(name, { skip: !pw && 'Playwright is not installed', timeout: 60_000 }, async (t) => {
  if (launchError) return t.skip(`Chromium did not launch: ${launchError.message}`)
  await fn()
})

pageTest('after the web sheet is adopted the bubble renders in the system face, 15/24, 38px for one line; typing 36px', async () => {
  const { page, context } = await widget(454)
  try {
    const cdp = await context.newCDPSession(page)
    await cdp.send('DOM.enable')
    await cdp.send('CSS.enable')
    const { root } = await cdp.send('DOM.getDocument', { depth: -1 })
    const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector: '[data-message-id="u"]' })
    const { fonts } = await cdp.send('CSS.getPlatformFontsForNode', { nodeId })
    assert.ok(fonts.length > 0 && fonts.every((f) => !f.isCustomFont), `a system face, not the bundled Inter: ${JSON.stringify(fonts)}`)
    const s = await page.$eval('[data-message-id="u"]', (n) => { const c = getComputedStyle(n); return [c.fontFamily, c.fontSize, c.lineHeight, Math.round(n.getBoundingClientRect().height)] })
    assert.match(s[0], /^-apple-system/, 'the system stack is in effect')
    assert.deepEqual(s.slice(1), ['15px', '24px', 38])
    assert.equal(Math.round(await page.$eval('.typing', (n) => n.getBoundingClientRect().height)), 36, 'the typing bubble is unchanged')
  } finally { await context.close() }
})

const rhythm = (page) => page.$eval('[data-message-id="r"]', (b) => {
  const gap = (a, c) => Math.round(c.getBoundingClientRect().top - a.getBoundingClientRect().bottom)
  const ps = b.querySelectorAll('.md-p')
  const lis = b.querySelectorAll('.md-list li')
  const pre = getComputedStyle(b.querySelector('.md-pre'))
  return { paragraph: gap(ps[0], ps[1]), item: gap(lis[0], lis[1]), code: parseFloat(pre.lineHeight) / parseFloat(pre.fontSize) }
})

pageTest('rich replies: 12px between paragraphs in the 454px quick-chat window, 14px from 480px; 4px between items; code at 1.5', async () => {
  for (const [width, paragraph] of [[454, 12], [600, 14]]) {
    const { page, context } = await widget(width)
    try {
      assert.deepEqual(await rhythm(page), { paragraph, item: 4, code: 1.5 }, `${width}px wide`)
    } finally { await context.close() }
  }
})
