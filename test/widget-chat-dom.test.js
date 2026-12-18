// Quick chat's message list in a real browser (Playwright Chromium), with a
// stub where the preload bridge would be, and a MutationObserver counting
// what each conversation push does to the DOM. The list must patch in place:
// a new message is appended (no existing message node removed), a growing
// (streaming) reply patches its text node, an unchanged thread (a poll, or a
// feed refetch) changes nothing at all, and the scroll stays where the user
// left it, or at the bottom when they were there. Skipped where Playwright
// (or its Chromium) is not installed.

const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const { pathToFileURL } = require('node:url')

let pw = null
try { pw = require('playwright') } catch {}

const WIDGET_URL = pathToFileURL(path.join(__dirname, '../src/widget.html')).href

function stubBridge () {
  const cma = (window.__cma = { calls: [] })
  const on = (name) => (fn) => { cma[name] = fn }
  const call = (name) => (...args) => { cma.calls.push([name, ...args]) }
  window.cmaWidget = {
    ...Object.fromEntries(['ready', 'drag', 'open', 'collapse', 'contextMenu', 'picker', 'workspaceMenu', 'pin', 'openInApp', 'openLink', 'openAttachment', 'copy', 'openAction'].map((n) => [n, call(n)])),
    onState: on('state'),
    onLayout: on('layout'),
    onConversation: on('conversation'),
    onAvatarCss: on('css'),
    reportHitRects () {},
    sendMessage: async (botId, body) => (cma.sendResult ? cma.sendResult(botId, body) : null),
    answer: async () => null,
    decide: async (input) => { cma.calls.push(['decide', input]); return null },
    noticeAction: async (botId, messageId, actionId) => { cma.calls.push(['noticeAction', botId, messageId, actionId]); return { ok: true } },
    voiceMemo: async (botId, messageId) => { cma.calls.push(['voiceMemo', botId, messageId]); return cma.memoAudio ? { bytes: new Uint8Array(cma.memoAudio), type: 'audio/wav' } : null },
    resume: async (botId, pieceId) => { cma.calls.push(['resume', botId, pieceId]); return cma.resumeResult ? cma.resumeResult(botId, pieceId) : null },
  }
  // Every mutation under the popover, by kind; message-node removals apart.
  cma.counts = { removed: 0, removedMessages: 0, removedDelivery: 0, added: 0, characterData: 0, attributes: 0 }
  cma.observe = () => {
    const popover = document.getElementById('popover')
    new MutationObserver((records) => {
      for (const r of records) {
        // The composer's typing placeholder animates on its own; the thread
        // is what is counted here.
        const target = r.target.nodeType === 1 ? r.target : r.target.parentElement
        if (target && target.closest('.compose-placeholder')) continue
        if (r.type === 'characterData') cma.counts.characterData++
        if (r.type === 'attributes') cma.counts.attributes++
        if (r.type !== 'childList') continue
        cma.counts.added += r.addedNodes.length
        cma.counts.removed += r.removedNodes.length
        for (const n of r.removedNodes) if (n.nodeType === 1 && n.classList.contains('message')) cma.counts.removedMessages++
        for (const n of r.removedNodes) if (n.nodeType === 1 && n.classList.contains('delivery')) cma.counts.removedDelivery++
        // A message's text node replaced (textContent = …) is a removal too.
        if (r.target.nodeType === 1 && r.target.classList.contains('message')) cma.counts.removedMessages += r.removedNodes.length
      }
    }).observe(popover, { subtree: true, childList: true, characterData: true, attributes: true })
  }
  cma.reset = () => { for (const k of Object.keys(cma.counts)) cma.counts[k] = 0 }
}

const BOT = { id: 'bot-1', name: 'Ada', avatar_color: '#f2c94c', avatar_shape: 'circle', mood: 'idle', waiting: null, needs_count: 0, label: 'Idle', paused: false, isManager: false }

const msg = (i, role = i % 2 ? 'assistant' : 'user', body = `Message ${i} ${'lorem ipsum dolor sit amet '.repeat(1 + (i % 3))}`) => ({ id: `m${i}`, role, body, created_at: new Date(Date.UTC(2026, 10, 28, 9, i)).toISOString() })
const thread = (from, to, extra = {}) => ({ bot_id: 'bot-1', history: true, pending: null, messages: Array.from({ length: to - from + 1 }, (_, k) => msg(from + k)), ...extra })

let browser = null
let launchError = null
test.before(async () => {
  if (!pw) return
  try { browser = await pw.chromium.launch() } catch (err) { launchError = err }
})
test.after(async () => { if (browser) await browser.close() })

const pageTest = (name, fn) => test(name, { skip: !pw && 'Playwright is not installed', timeout: 60_000 }, async (t) => {
  if (launchError) return t.skip(`Chromium did not launch: ${launchError.message}`)
  const context = await browser.newContext({ viewport: { width: 520, height: 560 } })
  const page = await context.newPage()
  await page.addInitScript(stubBridge)
  try {
    await fn(page)
  } finally {
    await context.close()
  }
})

async function openChat (page, conversation) {
  await page.goto(WIDGET_URL)
  await page.evaluate((bot) => {
    window.__cma.state({ bots: [bot], candidates: [], focused_bot_id: bot.id, dock_full: false, max_pinned: 12, workspace: null })
    window.__cma.layout({ expanded: true, mode: 'chat', botId: bot.id, dockTop: 0, popoverTop: 0, popoverHeight: 480, side: 'right', draggable: true })
  }, BOT)
  if (conversation) await push(page, conversation)
  await page.evaluate(() => { window.__cma.observe() })
}

const push = (page, conversation) => page.evaluate((c) => { window.__cma.conversation(c) }, conversation)
const counts = (page) => page.evaluate(() => { const c = { ...window.__cma.counts }; window.__cma.reset(); return c })
const flush = (page) => page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0))))
const texts = (page) => page.$$eval('[data-role="messages"] .message', (nodes) => nodes.map((n) => n.textContent))
const scroll = (page) => page.$eval('[data-role="messages"]', (el) => ({ top: el.scrollTop, max: el.scrollHeight - el.clientHeight }))
// Tag every message node, to tell afterwards which ones are the same nodes.
const tag = (page) => page.$$eval('[data-role="messages"] .message', (nodes) => nodes.forEach((n, i) => { n.__tag = i + 1 }))
const tags = (page) => page.$$eval('[data-role="messages"] .message', (nodes) => nodes.map((n) => n.__tag || 0))

pageTest('chat: a new message is appended; no existing message node is removed or replaced', async (page) => {
  await openChat(page, thread(1, 6))
  await tag(page)
  await counts(page)
  await push(page, thread(1, 7))
  await flush(page)
  const c = await counts(page)
  assert.equal(c.removedMessages, 0, 'no message node removed')
  assert.equal(c.removed - c.removedDelivery, 0, 'nothing removed but the "Delivered" line (the bot replied)')
  assert.equal(c.added, 1, 'one node added: the new message')
  assert.deepEqual(await tags(page), [1, 2, 3, 4, 5, 6, 0], 'the six old nodes are the same nodes; one new one at the end')
  assert.equal((await texts(page)).at(-1), msg(7).body)
})

pageTest('chat: the server window sliding past 20 messages keeps the older nodes (still no removals)', async (page) => {
  await openChat(page, thread(1, 20))
  await tag(page)
  await counts(page)
  await push(page, thread(2, 21))
  await flush(page)
  const c = await counts(page)
  assert.equal(c.removedMessages, 0)
  assert.equal(c.removed - c.removedDelivery, 0)
  assert.equal(c.added, 1)
  assert.equal((await texts(page)).length, 21, 'message 1 stays above the window, not torn down')
  assert.deepEqual((await tags(page)).slice(0, 20), Array.from({ length: 20 }, (_, i) => i + 1))
})

pageTest('chat: a streaming reply patches its text node in place', async (page) => {
  const base = thread(1, 4)
  await openChat(page, base)
  const reply = (body) => ({ ...base, messages: [...base.messages, { id: 'm5', role: 'assistant', body, created_at: base.messages[3].created_at }] })
  await push(page, reply('Thinking'))
  await tag(page)
  const textNode = await page.evaluateHandle(() => document.querySelector('[data-role="messages"] .message:last-child').firstChild)
  await counts(page)
  for (const body of ['Thinking about', 'Thinking about it', 'Thinking about it — done.']) {
    await push(page, reply(body))
    await flush(page)
    const c = await counts(page)
    assert.equal(c.removed, 0, `"${body}": nothing removed`)
    assert.equal(c.added, 0, `"${body}": nothing added`)
    assert.equal(c.characterData, 1, `"${body}": one text patch`)
    assert.equal((await texts(page)).at(-1), body)
  }
  assert.ok(await page.evaluate((n) => n === document.querySelector('[data-role="messages"] .message:last-child').firstChild, textNode), 'the same text node throughout')
  assert.deepEqual(await tags(page), [1, 2, 3, 4, 5])
})

pageTest('chat: an unchanged thread (a poll, a feed refetch, a state push) changes nothing in the DOM', async (page) => {
  await openChat(page, thread(1, 8))
  await counts(page)
  for (let i = 0; i < 5; i++) {
    await push(page, thread(1, 8))
    await page.evaluate((bot) => window.__cma.state({ bots: [bot], candidates: [], focused_bot_id: bot.id, dock_full: false, max_pinned: 12, workspace: null }), BOT)
  }
  await flush(page)
  assert.deepEqual(await counts(page), { removed: 0, removedMessages: 0, removedDelivery: 0, added: 0, characterData: 0, attributes: 0 })
})

pageTest('chat: a thread with a pending card, pushed again, leaves the card (and a half-made choice) alone', async (page) => {
  const pending = { id: 'q1', kind: 'question', prompt: 'Which one?', detail: '', options: [{ id: 'a', label: 'Apple' }, { id: 'b', label: 'Banana' }], allow_other: true, multiple: true, questions_count: 1, actionable: true }
  await openChat(page, thread(1, 3, { pending }))
  await page.click('.option[data-option-id="a"]')
  await counts(page)
  await push(page, thread(1, 3, { pending }))
  await flush(page)
  const c = await counts(page)
  assert.equal(c.added + c.removed + c.characterData, 0)
  assert.equal(await page.$$eval('.option.is-selected', (n) => n.length), 1)
})

pageTest('chat: stuck to the bottom, a new message scrolls into view; scrolled up, the view stays put', async (page) => {
  await openChat(page, thread(1, 16))
  let s = await scroll(page)
  assert.ok(s.max > 0, 'the thread overflows')
  assert.ok(s.max - s.top < 2, 'opens at the bottom')
  await push(page, thread(1, 17))
  await flush(page)
  // The thread glides to its end over a few frames (Grok Bot incoming feel).
  await page.waitForFunction(() => { const el = document.querySelector('[data-role="messages"]'); return el.scrollHeight - el.clientHeight - el.scrollTop < 2 }, null, { timeout: 2000 })
  s = await scroll(page)
  assert.ok(s.max - s.top < 2, 'still at the bottom after a new message')

  await page.$eval('[data-role="messages"]', (el) => { el.scrollTop = 40 })
  await push(page, thread(1, 18))
  await flush(page)
  assert.equal((await scroll(page)).top, 40, 'scrolled up: the new message does not yank the view')
  // A streaming reply growing while scrolled up: the view stays put too.
  const t = thread(1, 18)
  t.messages[17] = { ...t.messages[17], body: `${t.messages[17].body} and a much longer tail `.repeat(4) }
  await push(page, t)
  await flush(page)
  assert.equal((await scroll(page)).top, 40)
})

pageTest('chat: reopening the same bot keeps its thread on screen instead of flashing "Loading…"', async (page) => {
  await openChat(page, thread(1, 5))
  await tag(page)
  await page.evaluate(() => window.__cma.layout({ expanded: false, mode: 'chat', botId: null, dockTop: 0, popoverTop: 0, popoverHeight: 0, side: 'right', draggable: true }))
  await counts(page)
  await page.evaluate(() => window.__cma.layout({ expanded: true, mode: 'chat', botId: 'bot-1', dockTop: 0, popoverTop: 0, popoverHeight: 480, side: 'right', draggable: true }))
  await flush(page)
  assert.equal(await page.$$eval('.messages-empty', (n) => n.length), 0, 'no "Loading…" placeholder')
  assert.deepEqual(await tags(page), [1, 2, 3, 4, 5], 'the same nodes')
  await push(page, thread(1, 5))
  await flush(page)
  const c = await counts(page)
  assert.equal(c.removed, 0)
  assert.equal(c.added, 0)
})

pageTest('chat: opening another bot clears the last one’s thread', async (page) => {
  await openChat(page, thread(1, 5))
  await page.evaluate(() => window.__cma.layout({ expanded: true, mode: 'chat', botId: 'bot-2', dockTop: 0, popoverTop: 0, popoverHeight: 480, side: 'right', draggable: true }))
  await flush(page)
  assert.deepEqual(await texts(page), [])
  assert.equal(await page.$eval('.messages-empty', (n) => n.textContent), 'Loading…')
})

pageTest('chat: a message removed from the middle of the thread goes; the rest stay', async (page) => {
  await openChat(page, thread(1, 5))
  await tag(page)
  const t = thread(1, 5)
  t.messages.splice(2, 1)
  await push(page, t)
  await flush(page)
  assert.deepEqual(await tags(page), [1, 2, 4, 5])
})

pageTest('chat: a long-open popover keeps at most 200 rows, dropping the oldest', async (page) => {
  await openChat(page, thread(1, 20))
  for (let to = 21; to <= 215; to++) await push(page, thread(to - 19, to))
  await flush(page)
  const all = await texts(page)
  assert.equal(all.length, 200)
  assert.equal(all[0], msg(16).body)
  assert.equal(all.at(-1), msg(215).body)
})

pageTest('chat: a reply in markdown is drawn as markdown; a message\'s screenshot is its thumbnail and a file its card', async (page) => {
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
  await page.route('https://configuremyai.com/desktop/attachments/**', (route) => route.fulfill({ status: 200, contentType: 'image/png', body: png }))
  await openChat(page)
  await push(page, { bot_id: 'bot-1', history: true, pending: null, messages: [
    { id: 'u1', role: 'user', body: 'Shared my screen', created_at: null, screenshot: true, attachments: [{ kind: 'screenshot', name: 'screenshot.png', mime: 'image/png', url: 'https://configuremyai.com/desktop/attachments/s/screenshot.png' }] },
    { id: 'u2', role: 'user', body: '', created_at: null, attachments: [{ kind: 'file', name: 'report.pdf', mime: 'application/pdf', size: 4096, url: 'https://configuremyai.com/desktop/attachments/r/report.pdf' }] },
    { id: 'a1', role: 'assistant', body: '**Done.**\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n[link](https://example.com)', created_at: null },
  ] })
  await flush(page)
  assert.equal(await page.locator('.message.has-screenshot .att-thumb img').getAttribute('src'), 'https://configuremyai.com/desktop/attachments/s/screenshot.png')
  assert.equal(await page.locator('.message.has-screenshot').evaluate((n) => getComputedStyle(n, '::before').content), 'none', 'no "Screenshot" label over a picture')
  assert.match(await page.locator('.message .att-card[title="report.pdf"]').textContent(), /report\.pdf4 KB/)
  const reply = page.locator('.message.is-assistant.is-md')
  assert.equal(await reply.locator('strong').textContent(), 'Done.')
  assert.equal(await reply.locator('.md-table-scroll table td').count(), 2)
  await reply.locator('a').click()
  await page.locator('.message .att-card[title="report.pdf"]').click()
  assert.deepEqual(await page.evaluate(() => window.__cma.calls.filter((c) => c[0] === 'openLink' || c[0] === 'openAttachment')), [['openLink', 'https://example.com'], ['openAttachment', 'https://configuremyai.com/desktop/attachments/r/report.pdf']])
})

pageTest('chat: a bot\'s action tags never show; the user\'s own text is kept as typed', async (page) => {
  const base = thread(1, 2)
  await openChat(page, { ...base, messages: [
    ...base.messages,
    { id: 'm3', role: 'user', body: 'Use <b>bold</b>', created_at: base.messages[1].created_at },
    { id: 'm4', role: 'assistant', body: 'Great! Confirm the Trading Bot. <open_chat config="9th Coding System (7fbb822a)" summary="Confirm bot creation: Trading Bot" />', created_at: base.messages[1].created_at },
  ] })
  await flush(page)
  const all = await texts(page)
  assert.equal(all.at(-1), 'Great! Confirm the Trading Bot.')
  assert.equal(all.at(-2), 'Use <b>bold</b>')
})

pageTest('chat: a reply\'s action cards under its words; Open sends the bot and the card id', async (page) => {
  const base = thread(1, 2)
  await openChat(page, { ...base, messages: [...base.messages, { id: 'm3', role: 'assistant', body: 'Report ready.', created_at: base.messages[1].created_at, actions: [{ id: '31', title: 'Weekly report', subtitle: null, label: 'Open', app: true }] }] })
  await flush(page)
  const row = page.locator('[data-role="messages"] .message').last()
  assert.equal(await row.locator('.action-card').count(), 1)
  assert.equal(await row.locator('.action-title').textContent(), 'Weekly report')
  assert.equal(await row.locator('.action-subtitle').count(), 0)
  await row.locator('.action-open').click()
  assert.deepEqual(await page.evaluate(() => window.__cma.calls.filter((c) => c[0] === 'openAction')), [['openAction', 'bot-1', '31']])
  assert.equal(await page.locator('[data-role="messages"] .message .action-card').count(), 1, 'only the reply that has cards')
})

// A second of silence as a WAV, 8 kHz mono 8-bit: real audio Chromium plays.
function wavBytes (seconds = 2) {
  const rate = 8000
  const n = rate * seconds
  const b = Buffer.alloc(44 + n, 128)
  b.write('RIFF', 0); b.writeUInt32LE(36 + n, 4); b.write('WAVE', 8); b.write('fmt ', 12)
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(rate, 24)
  b.writeUInt32LE(rate, 28); b.writeUInt16LE(1, 32); b.writeUInt16LE(8, 34); b.write('data', 36); b.writeUInt32LE(n, 40)
  return [...b]
}

pageTest('chat: a ready voice memo is an audio bubble: play loads the audio once, time left, speed, transcript folded', async (page) => {
  const memo = { state: 'ready', transcript: 'The launch plan is ready. Ada needs a review.', reason: '' }
  await openChat(page, thread(1, 1, { messages: [{ id: 'v1', role: 'assistant', body: 'The launch plan is ready. Ada needs a review.', created_at: new Date().toISOString(), voice_memo: memo }] }))
  assert.equal(await page.isVisible('.voice-memo [data-role="memo-play"]'), true)
  assert.equal(await page.$eval('.voice-memo__transcript', (d) => d.open), false, 'transcript folded')
  assert.equal(await page.textContent('.voice-memo__text'), memo.transcript)
  await page.evaluate((bytes) => { window.__cma.memoAudio = bytes }, wavBytes(2))
  await page.click('[data-role="memo-play"]')
  await page.waitForFunction(() => /^-0:0[12]$/.test(document.querySelector('[data-role="memo-time"]').textContent))
  assert.deepEqual(await page.evaluate(() => window.__cma.calls.filter((c) => c[0] === 'voiceMemo')), [['voiceMemo', 'bot-1', 'v1']])
  for (const label of ['1.25×', '1.5×', '2×', '1×']) {
    await page.click('[data-role="memo-speed"]')
    assert.equal(await page.textContent('[data-role="memo-speed"]'), label)
  }
  // A poll with the same thread keeps the very same bubble (no rebuild mid-play).
  await page.$eval('.voice-memo', (n) => { n.__keep = true })
  await push(page, thread(1, 1, { messages: [{ id: 'v1', role: 'assistant', body: 'The launch plan is ready. Ada needs a review.', created_at: new Date().toISOString(), voice_memo: memo }] }))
  await flush(page)
  assert.equal(await page.$eval('.voice-memo', (n) => n.__keep === true), true)
  await page.click('[data-role="memo-play"]')
  await page.click('[data-role="memo-play"]')
  assert.equal((await page.evaluate(() => window.__cma.calls.filter((c) => c[0] === 'voiceMemo'))).length, 1, 'fetched once')
})

pageTest('chat: a voice memo being made, or one that failed, keeps the words with one line saying so', async (page) => {
  const msg = (state, reason = '') => ({ id: 'v2', role: 'assistant', body: 'Here is the summary.', created_at: new Date().toISOString(), voice_memo: { state, transcript: '', reason } })
  await openChat(page, thread(1, 1, { messages: [msg('pending')] }))
  assert.equal(await page.textContent('[data-message-id="v2"] [data-role="memo-status"]'), 'Making a voice memo…')
  assert.match(await page.textContent('[data-message-id="v2"]'), /^Here is the summary\./)
  await push(page, thread(1, 1, { messages: [msg('failed', 'Speech is off for this workspace.')] }))
  await flush(page)
  assert.equal(await page.textContent('[data-message-id="v2"] [data-role="memo-status"]'), 'No voice memo: Speech is off for this workspace.')
  // Main couldn't fetch it: the bubble says so instead of spinning.
  await push(page, thread(1, 1, { messages: [{ ...msg('ready'), voice_memo: { state: 'ready', transcript: 'x', reason: '' } }] }))
  await flush(page)
  await page.click('[data-role="memo-play"]')
  await page.waitForSelector('.voice-memo__error:not([hidden])')
  assert.match(await page.textContent('.voice-memo__error'), /Couldn’t load this voice memo/)
})

pageTest('chat: interrupted work shows above the card with Resume; a refusal shows the server\'s sentence; resumed, it goes', async (page) => {
  const item = { id: '501', title: 'Draft the Q3 report', worker: 'Research bot', summary: 'Got through two of five sections.', finished_at: null }
  await openChat(page, thread(1, 2, { interrupted: [item] }))
  assert.equal(await page.isVisible('[data-role="interrupted"]'), true)
  assert.equal(await page.textContent('.chat-interrupted__line'), 'Interrupted before it finished · Draft the Q3 report')
  assert.equal(await page.textContent('.chat-interrupted__detail'), 'Research bot — Got through two of five sections.')
  await page.evaluate((item) => { window.__cma.resumeResult = (botId) => ({ bot_id: botId, history: true, pending: null, messages: [], interrupted: [item], resume_error: 'Research bot is paused.' }) }, item)
  await page.click('[data-role="resume"]')
  await flush(page)
  assert.deepEqual(await page.evaluate(() => window.__cma.calls.filter((c) => c[0] === 'resume')), [['resume', 'bot-1', '501']])
  assert.equal(await page.textContent('.error-line'), 'Research bot is paused.')
  assert.equal(await page.isVisible('[data-role="resume"]'), true, 'still there to try again')
  await page.evaluate(() => { window.__cma.resumeResult = (botId) => ({ bot_id: botId, history: true, pending: null, messages: [], running_work: [{ id: 'w1', title: 'Draft the Q3 report' }] }) })
  await page.click('[data-role="resume"]')
  await flush(page)
  assert.equal(await page.isVisible('[data-role="interrupted"]'), false)
  assert.equal(await page.$('.error-line'), null)
  // An older server: no key, nothing drawn.
  await push(page, thread(1, 2))
  assert.equal(await page.isVisible('[data-role="interrupted"]'), false)
})

pageTest('chat: a Manager proposal the server offers it on shows "Always allow" between Decline and Approve, and sends it', async (page) => {
  const pending = { id: 'run-7', kind: 'approval', prompt: 'Run the briefing?', detail: '', options: [], allow_other: false, multiple: false, questions_count: 1, actionable: true, always_allow: true, always_allow_label: 'Always allow for Research bot' }
  await openChat(page, thread(1, 2, { pending }))
  assert.deepEqual(await page.$$eval('.pending-actions button', (b) => b.map((n) => n.textContent)), ['Decline', 'Always allow for Research bot', 'Approve'])
  assert.match(await page.getAttribute('[data-role="always-allow"]', 'title'), /revoke it in Manager settings/)
  await page.click('[data-role="always-allow"]')
  const calls = await page.evaluate(() => window.__cma.calls.filter((c) => c[0] === 'decide'))
  assert.deepEqual(calls, [['decide', { bot_id: 'bot-1', pending_id: 'run-7', decision: 'always_allow' }]])
  // Not offered (or an older server): the two buttons as before.
  await push(page, thread(1, 2, { pending: { ...pending, id: 'run-8', always_allow: undefined, always_allow_label: undefined } }))
  await flush(page)
  assert.deepEqual(await page.$$eval('.pending-actions button', (b) => b.map((n) => n.textContent)), ['Decline', 'Approve'])
})

pageTest('chat: a poll that brings "Always allow" for the card already up draws it again', async (page) => {
  const pending = { id: 'run-9', kind: 'approval', prompt: 'Run the research?', detail: '', options: [], allow_other: false, multiple: false, questions_count: 1, actionable: true }
  await openChat(page, thread(1, 2, { pending }))
  assert.equal(await page.locator('[data-role="always-allow"]').count(), 0)
  await push(page, thread(1, 2, { pending: { ...pending, always_allow: true, always_allow_label: 'Always allow' } }))
  await flush(page)
  assert.equal(await page.locator('[data-role="always-allow"]').count(), 1)
})

pageTest('chat: a reply another provider answered shows the recovery card; a button sends the bot, message and action', async (page) => {
  const notice = { id: 'r1', kind: 'provider_failure', code: 'outage', text: 'OpenAI isn’t responding.', note: 'Configure My AI answered this one.', compact: false,
    actions: [{ id: 'switch', label: 'Switch to Claude', primary: true }, { id: 'use_cma', label: 'Use Configure My AI', primary: false }, { id: 'retry', label: 'Retry', primary: false }] }
  await openChat(page, thread(1, 1, { messages: [{ id: 'r1', role: 'assistant', body: 'Here is the summary.', created_at: new Date().toISOString(), notice }] }))
  const card = page.locator('[data-message-id="r1"] .msg-notice.is-recovery')
  assert.equal(await card.locator('.notice-text').textContent(), 'OpenAI isn’t responding.')
  assert.deepEqual(await card.locator('.notice-action').allTextContents(), ['Switch to Claude', 'Use Configure My AI', 'Retry'])
  await card.locator('[data-action-id="retry"]').click()
  assert.deepEqual(await page.evaluate(() => window.__cma.calls.filter((c) => c[0] === 'noticeAction')), [['noticeAction', 'bot-1', 'r1', 'retry']])
})
