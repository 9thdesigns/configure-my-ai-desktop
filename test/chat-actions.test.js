// The Manager's action cards (src/chat-actions.js, contract
// manager.message_actions.v1): only a finished action with a page to open
// is drawn; its url never reaches a page (the page sends back an id and main
// looks the url up); a server without `actions` changes nothing.

const test = require('node:test')
const assert = require('node:assert/strict')
const A = require('../src/chat-actions')
const chat = require('../src/widget-chat')
const composer = require('../src/island-composer')
const { isAppUrl } = require('../src/url-policy')

const DONE = { id: 4211, type: 'create_bot', title: 'Trading Bot', subtitle: 'Bot created', state: 'done', label: 'Open', target: { kind: 'url', url: 'https://configuremyai.com/bots/7fbb822a' }, payload: { secret: 'x' } }
const CONFIRM = { id: 4212, type: 'create_bot', title: 'Trading Bot', subtitle: null, state: 'proposed', label: 'Confirm', target: { kind: 'confirm', run_id: 4212 }, payload: {} }

test('only done actions with an http(s) page are kept; the rest is dropped or cleaned', () => {
  const out = A.validActions([
    DONE,
    CONFIRM,
    { ...DONE, id: 2, state: 'running' },
    { ...DONE, id: 3, state: 'failed', label: 'Retry' },
    { ...DONE, id: 4, target: null },
    { ...DONE, id: 5, target: { kind: 'url', url: 'javascript:alert(1)' } },
    { ...DONE, id: 6, target: { kind: 'url', url: '/bots/relative' } },
    { ...DONE, id: 7, target: { kind: 'url', url: 'https://user:pw@configuremyai.com/x' } },
    { ...DONE, id: 8, title: '' },
    { ...DONE, id: '../x' },
    { ...DONE, state: 'done' }, // a duplicate id
    { ...DONE, id: 9, title: 'Docs\u0000\n  page', subtitle: '', label: null, target: { kind: 'url', url: 'https://example.com/docs' } },
    null, 'x',
  ], { isAppUrl })
  assert.deepEqual(out, [
    { id: '4211', type: 'create_bot', title: 'Trading Bot', subtitle: 'Bot created', label: 'Open', url: 'https://configuremyai.com/bots/7fbb822a', app: true },
    { id: '9', type: 'create_bot', title: 'Docs page', subtitle: null, label: 'Open', url: 'https://example.com/docs', app: false },
  ])
  assert.deepEqual(A.validActions(undefined), [])
  assert.deepEqual(A.validActions('nope'), [])
  assert.equal(A.validActions(Array.from({ length: 30 }, (_, i) => ({ ...DONE, id: i + 1 })), { isAppUrl }).length, A.MAX_ACTIONS)
  assert.deepEqual(A.rendererActions(out), [
    { id: '4211', title: 'Trading Bot', subtitle: 'Bot created', label: 'Open', app: true },
    { id: '9', title: 'Docs page', subtitle: null, label: 'Open', app: false },
  ])
})

test('main: a Manager reply keeps its cards; the page gets them without urls; main finds a card by id', () => {
  const c = chat.conversationFrom({ bot_id: 'manager', thread_id: 't1', messages: [
    { id: 1, role: 'user', body: 'Make a trading bot', actions: [DONE] },
    { id: 2, role: 'assistant', body: 'Done.', actions: [DONE, CONFIRM] },
    { id: 3, role: 'assistant', body: '', actions: [{ ...DONE, id: 77 }] },
    { id: 4, role: 'assistant', body: 'No cards here.' },
  ] }, 'manager')
  assert.deepEqual(c.messages.map((m) => [m.id, m.actions ? m.actions.map((a) => a.id) : null]), [['1', null], ['2', ['4211']], ['3', ['77']], ['4', null]])
  assert.equal('actions' in c.messages[3], false, 'an older server: no key at all')
  const page = chat.popoverConversation('manager', c, null)
  assert.deepEqual(page.messages[1].actions, [{ id: '4211', title: 'Trading Bot', subtitle: 'Bot created', label: 'Open', app: true }])
  assert.doesNotMatch(JSON.stringify(page), /configuremyai\.com\/bots|secret/)
  assert.equal(chat.actionIn(c, '4211').url, 'https://configuremyai.com/bots/7fbb822a')
  assert.equal(chat.actionIn(c, '4212'), null, 'a Confirm is the pending approval, never a card')
  assert.equal(chat.actionIn(c, 4211), null)
  assert.equal(chat.actionIn(null, '4211'), null)
})

test('the island: history and a settled reply carry their cards (without urls); a streaming reply none yet', () => {
  const conversation = chat.conversationFrom({ bot_id: 'manager', thread_id: 't1', messages: [
    { id: 1, role: 'user', body: 'Earlier' },
    { id: 2, role: 'assistant', body: 'Made it.', actions: [{ ...DONE, id: 50 }] },
    { id: 3, role: 'user', body: 'Make a trading bot' },
    { id: 4, role: 'assistant', body: 'Great, the Trading Bot is ready.', actions: [DONE] },
  ] }, 'manager')
  const sent = { id: '3', body: 'Make a trading bot' }
  const before = composer.composerView({ conversation, sent })
  assert.deepEqual(before.history.map((m) => m.actions ? m.actions.map((a) => a.id) : null), [null, ['50']])
  assert.deepEqual(before.reply.actions.map((a) => a.id), ['4211'])
  assert.doesNotMatch(JSON.stringify(before), /https:\/\//)
  // Streaming: no cards. Settled (the streamed id may differ): the reply's cards.
  assert.equal(composer.composerView({ conversation, sent, live: { id: 'x9', body: 'Great, the', streaming: true } }).reply.actions, undefined)
  assert.deepEqual(composer.composerView({ conversation, sent, live: { id: 'x9', body: 'Great, the Trading Bot is ready.', streaming: false } }).reply.actions.map((a) => a.id), ['4211'])
  assert.deepEqual(composer.composerView({ conversation, sent, live: { id: '4', body: 'Great, the Trading Bot is ready.', streaming: false } }).reply.actions.map((a) => a.id), ['4211'])
  // No `actions` from the server: the view is as before.
  const plain = chat.conversationFrom({ bot_id: 'manager', thread_id: 't1', messages: [{ id: 3, role: 'user', body: 'Make a trading bot' }, { id: 4, role: 'assistant', body: 'Hi' }] }, 'manager')
  assert.deepEqual(composer.composerView({ conversation: plain, sent }).reply, { id: '4', body: 'Hi' })
})
