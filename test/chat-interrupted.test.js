// "Interrupted before it finished" with Resume (src/chat-interrupted.js):
// what main keeps from the server's `interrupted`, what a page may see, the
// resume request, and the rows the island and quick chat draw.

const test = require('node:test')
const assert = require('node:assert/strict')
const I = require('../src/chat-interrupted')
const chat = require('../src/widget-chat')
const composer = require('../src/island-composer')
const { isAppUrl } = require('../src/url-policy')
const { createWidgetStore, createWidgetFeed } = require('../src/widget-feed')

const URL_FOR = (bot, piece) => `https://configuremyai.com/desktop/widget/bots/${bot}/pieces/${piece}/resume`
const PIECE = { id: 501, title: 'Draft the Q3 report', worker: 'Research bot', summary: 'Got through two of five sections.', finished_at: '2026-12-09T10:58:00Z', resume_url: URL_FOR('manager', 501) }

test('main keeps a resume path only for our own endpoint, for that very piece', () => {
  const [kept] = I.validInterrupted([PIECE], { isAppUrl })
  assert.deepEqual(kept, { id: '501', title: 'Draft the Q3 report', worker: 'Research bot', summary: 'Got through two of five sections.', finished_at: '2026-12-09T10:58:00Z', path: '/desktop/widget/bots/manager/pieces/501/resume' })
  for (const resume_url of [
    'https://evil.example/desktop/widget/bots/manager/pieces/501/resume',
    URL_FOR('manager', 502),
    `${URL_FOR('manager', 501)}?then=/admin`,
    `${URL_FOR('manager', 501)}#x`,
    'https://configuremyai.com/manager/actions/501/confirm',
    'http://configuremyai.com/desktop/widget/bots/manager/pieces/501/resume',
    'https://user:pw@configuremyai.com/desktop/widget/bots/manager/pieces/501/resume',
    'javascript:alert(1)',
    null,
  ]) assert.deepEqual(I.validInterrupted([{ ...PIECE, resume_url }], { isAppUrl }), [], String(resume_url))
})

test('rows are plain text, newest first as sent, at most five, no repeats; an older server sends none', () => {
  const many = Array.from({ length: 8 }, (_, i) => ({ ...PIECE, id: 600 + i, resume_url: URL_FOR('manager', 600 + i) }))
  assert.equal(I.validInterrupted(many, { isAppUrl }).length, 5)
  assert.equal(I.validInterrupted([PIECE, PIECE], { isAppUrl }).length, 1)
  const [tidy] = I.validInterrupted([{ ...PIECE, title: '<img src=x onerror=alert(1)>Report\n', worker: null, summary: '', finished_at: 'soon' }], { isAppUrl })
  assert.equal(tidy.title, 'Report')
  assert.equal(tidy.worker, null)
  assert.equal(tidy.summary, null)
  assert.equal(tidy.finished_at, null)
  assert.deepEqual(I.validInterrupted(undefined, { isAppUrl }), [])
  assert.deepEqual(I.validInterrupted([{ ...PIECE, title: '' }], { isAppUrl }), [])
})

test('the conversation carries them for main; a page sees them without the path', () => {
  const c = chat.conversationFrom({ bot_id: 'manager', messages: [], interrupted: [PIECE], outcome: 'resumed' }, 'manager')
  assert.equal(c.interrupted[0].path, '/desktop/widget/bots/manager/pieces/501/resume')
  assert.equal(c.resumed, true)
  assert.equal(chat.interruptedIn(c, '501').title, 'Draft the Q3 report')
  assert.equal(chat.interruptedIn(c, '999'), null)
  const page = chat.popoverConversation('manager', c, null)
  assert.deepEqual(page.interrupted, [{ id: '501', title: 'Draft the Q3 report', worker: 'Research bot', summary: 'Got through two of five sections.', finished_at: '2026-12-09T10:58:00Z' }])
  assert.ok(!JSON.stringify(page).includes('/resume'))
  const island = composer.composerView({ manager: null, conversation: c })
  assert.ok(!JSON.stringify(island.interrupted).includes('/resume') && island.interrupted.length === 1)
  assert.equal(composer.composerView({ manager: null, conversation: c, fresh: true }).interrupted, undefined, 'a new session shows none')
  assert.ok(!('interrupted' in chat.conversationFrom({ bot_id: 'manager', messages: [] }, 'manager')), 'older server')
})

test('resumePiece POSTs the validated path for that bot, and reports a refusal in the server\'s words', async () => {
  const calls = []
  let answer = { status: 200, json: { bot_id: 'manager', messages: [], interrupted: [], outcome: 'resumed' } }
  const feed = createWidgetFeed({ store: createWidgetStore(), request: async (req) => { calls.push(req); return req.method === 'GET' ? { status: 401 } : answer } })
  const ok = await feed.resumePiece('manager', '/desktop/widget/bots/manager/pieces/501/resume')
  assert.equal(ok.conversation.resumed, true)
  assert.deepEqual(calls.find((c) => c.method === 'POST'), { method: 'POST', path: '/desktop/widget/bots/manager/pieces/501/resume', body: {}, csrfToken: null })

  answer = { status: 422, json: { error: 'Research bot is paused.', code: 'paused', conversation: { bot_id: 'manager', messages: [], interrupted: [PIECE] } } }
  const refused = await feed.resumePiece('manager', '/desktop/widget/bots/manager/pieces/501/resume', { conversationId: 'thr-9' })
  assert.equal(refused.error, 'Research bot is paused.')
  assert.equal(refused.conversation.interrupted.length, 1)
  assert.deepEqual(calls.filter((c) => c.method === 'POST').at(-1).body, { conversation_id: 'thr-9' })

  answer = { status: 500 }
  assert.equal(await feed.resumePiece('manager', '/desktop/widget/bots/manager/pieces/501/resume'), null)
  const before = calls.length
  assert.equal(await feed.resumePiece('manager', '/desktop/widget/bots/other/pieces/501/resume'), null, 'another bot\'s path')
  assert.equal(await feed.resumePiece('manager', '/manager/actions/501/confirm'), null)
  assert.equal(calls.length, before, 'nothing was sent')
})
