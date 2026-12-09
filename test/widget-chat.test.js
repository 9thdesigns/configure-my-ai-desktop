const test = require('node:test')
const assert = require('node:assert/strict')
const C = require('../src/widget-chat')
const fixture = require('./fixtures/widget.json')
const { widgetStateFrom } = require('../src/widget-state')
const { ADA, LIN, LIN_SESSION, OPS, OPS_SESSION, OPS_MESSAGE } = require('./ids')

const sample = {
  bot_id: 22,
  url: 'https://configuremyai.com/bots/22',
  messages: [
    { id: 1, role: 'user', body: 'Ship it?', created_at: '2026-11-27T05:00:00Z' },
    { id: 2, role: 'assistant', body: 'Line one\r\nLine two\u0007', created_at: 'nope' },
    { id: 3, role: 'robot', body: 'x' },
    { id: 4, body: '' },
    { id: 'bad id', body: 'y' },
  ],
  pending: { id: 9, kind: 'question', prompt: 'Which repo?', options: [{ id: 'a', label: 'Web' }, { id: 'b', label: 'Desktop' }, { id: 'a', label: 'dup' }, { label: 'no id' }] },
}

test('paths are built from validated ids', () => {
  assert.equal(C.messagesPath(22), '/desktop/widget/bots/22/messages?limit=20')
  assert.equal(C.botPath('22', 'answer'), '/desktop/widget/bots/22/answer')
  assert.equal(C.messagesPath('../x'), null)
  // The island asks for more of the session; the server's ceiling is 50.
  assert.equal(C.messagesPath('manager', null, 30), '/desktop/widget/bots/manager/messages?limit=30')
  assert.equal(C.messagesPath('manager', null, 500), '/desktop/widget/bots/manager/messages?limit=50')
  assert.equal(C.messagesPath('manager', null, 'x'), '/desktop/widget/bots/manager/messages?limit=20')
})

test('newThread (the island\'s Reset) asks for a new thread, unless a conversation is pinned', () => {
  assert.deepEqual(C.composeFrom({ bot_id: 'manager', body: 'Start over' }, { newThread: true }).body, { body: 'Start over', new_thread: true })
  assert.deepEqual(C.composeFrom({ bot_id: 'manager', body: 'Hi' }).body, { body: 'Hi' })
  // One id per send, sent again on a retry: the server dedupes on it.
  assert.deepEqual(C.composeFrom({ bot_id: 'manager', body: 'Hi' }, { requestId: '0b7e5a3e-1c52-4a3e-9d3b-5d1e3f6a7b8c' }).body,
    { body: 'Hi', request_id: '0b7e5a3e-1c52-4a3e-9d3b-5d1e3f6a7b8c' })
  assert.equal(C.composeFrom({ bot_id: 'manager', body: 'Hi' }, { requestId: 'x y<' }).body.request_id, undefined, 'junk ids are dropped')
  assert.equal(C.composeFrom({ bot_id: 'manager', body: 'Hi' }, { newThread: true, conversationId: 'abc' }).body.new_thread, undefined)
})

test('a long message is kept whole up to 12,000 characters', () => {
  const c = C.conversationFrom({ bot_id: 'manager', messages: [{ id: 1, role: 'assistant', body: 'x'.repeat(10000) }] }, 'manager')
  assert.equal(c.messages[0].body.length, 10000)
})

test('a conversation is rebuilt: messages cleaned, roles known, pending options de-duplicated', () => {
  const c = C.conversationFrom(sample, '22')
  assert.equal(c.bot_id, '22')
  assert.equal(c.url, 'https://configuremyai.com/bots/22')
  assert.deepEqual(c.messages.map((m) => [m.id, m.role, m.body, m.created_at]), [
    ['1', 'user', 'Ship it?', '2026-11-27T05:00:00.000Z'],
    ['2', 'assistant', 'Line one\nLine two', null],
    ['3', 'assistant', 'x', null],
  ])
  assert.deepEqual(c.pending, { id: '9', kind: 'question', prompt: 'Which repo?', detail: '', options: [{ id: 'a', label: 'Web' }, { id: 'b', label: 'Desktop' }], allow_other: true, multiple: false, questions_count: 1 })
})

test('the wrong bot, junk, or a foreign url is refused', () => {
  assert.equal(C.conversationFrom(sample, '23'), null)
  assert.equal(C.conversationFrom(null), null)
  assert.equal(C.conversationFrom([]), null)
  assert.equal(C.conversationFrom({ ...sample, url: 'https://evil.com' }, 22).url, null)
})

test('only the last 20 messages are kept', () => {
  const messages = Array.from({ length: 60 }, (_, i) => ({ id: i + 1, body: `m${i + 1}` }))
  const c = C.conversationFrom({ bot_id: 1, messages })
  assert.equal(c.messages.length, 20)
  assert.equal(c.messages[0].body, 'm41')
  assert.equal(c.messages.at(-1).body, 'm60')
})

test('approvals carry no options; unknown pending kinds are dropped', () => {
  assert.deepEqual(C.conversationFrom({ bot_id: 1, pending: { id: 2, kind: 'approval', prompt: 'Deploy?', options: [{ id: 'a', label: 'x' }] } }).pending,
    { id: '2', kind: 'approval', prompt: 'Deploy?', detail: '', options: [], allow_other: false, multiple: false, questions_count: 1 })
  assert.equal(C.conversationFrom({ bot_id: 1, pending: { id: 2, kind: 'payment' } }).pending, null)
})

test('a message from the renderer is rebuilt', () => {
  assert.deepEqual(C.composeFrom({ bot_id: '22', body: '  hi  ' }), { botId: '22', path: '/desktop/widget/bots/22/messages', body: { body: 'hi' } })
  assert.equal(C.composeFrom({ bot_id: '22', body: '   ' }), null)
  assert.equal(C.composeFrom({ bot_id: '../x', body: 'hi' }), null)
})

test('answers go to the /desktop/widget answer wrapper, for bots waiting on a question', () => {
  const state = widgetStateFrom(fixture)
  assert.deepEqual(C.answerFrom({ bot_id: OPS, pending_id: OPS_MESSAGE, option_ids: ['eu-west-1', 'eu-west-1', 'us east 1', 7], text: '' }, state), {
    botId: OPS,
    path: `/desktop/widget/bots/${OPS}/answer`,
    body: { pending_id: OPS_MESSAGE, option_ids: ['eu-west-1', 'us east 1'], text: '' },
  })
  assert.deepEqual(C.answerFrom({ bot_id: OPS, text: ' eu-west ' }, state).body, { option_ids: [], text: 'eu-west' }, 'pending_id is optional')
  assert.deepEqual(C.answerFrom({ bot_id: OPS, skip: true, pending_id: '../x' }, state).body, { skip: true })
  assert.equal(C.answerFrom({ bot_id: OPS }, state), null, 'nothing chosen, nothing typed, not a skip')
  assert.equal(C.answerFrom({ bot_id: LIN, text: 'x' }, state), null, 'Lin is waiting on an approval, not a question')
  assert.equal(C.answerFrom({ bot_id: 'manager', text: 'x' }, state), null, 'the manager asks in replies, not cards')
  assert.equal(C.answerFrom({ bot_id: OPS, text: 'x' }, null), null)
})

test('approvals go to the approval wrapper, the manager\'s proposals included', () => {
  const state = widgetStateFrom(fixture)
  assert.deepEqual(C.decisionFrom({ bot_id: LIN, decision: 'approve' }, state), { botId: LIN, path: `/desktop/widget/bots/${LIN}/approval`, body: { decision: 'approve' } })
  assert.deepEqual(C.decisionFrom({ bot_id: LIN, decision: 'decline', pending_id: LIN_SESSION }, state).body, { pending_id: LIN_SESSION, decision: 'decline' })
  const proposing = widgetStateFrom({ ...fixture, manager: { ...fixture.manager, state: { ...fixture.manager.state, waiting: 'approval' } } })
  assert.equal(C.decisionFrom({ bot_id: 'manager', decision: 'approve' }, proposing).path, '/desktop/widget/bots/manager/approval')
  assert.equal(C.decisionFrom({ bot_id: LIN, decision: 'delete-everything' }, state), null)
  assert.equal(C.decisionFrom({ bot_id: OPS, decision: 'approve' }, state), null, 'Ops is waiting on a question')
  assert.equal(C.decisionFrom({ bot_id: ADA, decision: 'approve' }, state), null, 'Ada is not waiting')
})

test('the popover: server history and card when there is one, the card from the state otherwise', () => {
  const state = widgetStateFrom(fixture)
  assert.deepEqual(C.popoverConversation(OPS, null, state).pending, {
    id: OPS_MESSAGE, kind: 'question', prompt: 'Which region?', detail: '',
    options: [{ id: 'us-east-1', label: 'US East' }, { id: 'eu-west-1', label: 'EU West' }],
    allow_other: true, multiple: false, questions_count: 1, actionable: true,
  }, 'lettered options straight from the feed')
  const lin = C.popoverConversation(LIN, null, state)
  assert.equal(lin.history, false)
  assert.equal(lin.pending.kind, 'approval')
  assert.deepEqual(lin.pending.options, [])
  assert.equal(lin.pending.actionable, true)
  assert.equal(C.popoverConversation('manager', null, state).pending.actionable, false, 'manager questions hand over to the app')
  assert.equal(C.popoverConversation(ADA, null, state).pending, null)

  const ops = C.popoverConversation(OPS, C.conversationFrom({ ...sample, bot_id: OPS }), state)
  assert.equal(ops.history, true)
  assert.equal(ops.messages.length, 3)
  assert.deepEqual(ops.pending.options.map((o) => o.label), ['Web', 'Desktop'], 'the server conversation wins')
  assert.equal(ops.pending.actionable, true)
  const multi = C.popoverConversation(OPS, C.conversationFrom({ ...sample, bot_id: OPS, pending: { ...sample.pending, questions_count: 3 } }), state)
  assert.equal(multi.pending.actionable, false, 'several questions: answered in the app')
  assert.equal(C.popoverConversation(OPS, C.conversationFrom({ bot_id: OPS, messages: [] }), state).pending, null, 'the server says nothing is pending')
})

test('option letters', () => {
  assert.deepEqual([0, 1, 2, 3].map(C.optionLetter), ['A', 'B', 'C', 'D'])
  assert.equal(C.optionLetter(30), '')
})

test('"Always allow": only a Manager approval the server offers it on, and only the Manager can send it', () => {
  const offered = C.conversationFrom({ bot_id: 'manager', messages: [], pending: { id: 'run-7', kind: 'approval', prompt: 'Run the briefing?', always_allow: true, always_allow_label: 'Always allow for <b>Research</b> bot' } }, 'manager')
  assert.equal(offered.pending.always_allow, true)
  assert.equal(offered.pending.always_allow_label, 'Always allow for Research bot')
  assert.equal(C.conversationFrom({ bot_id: 'manager', messages: [], pending: { id: 'run-7', kind: 'approval', prompt: 'x', always_allow: true, always_allow_label: null } }, 'manager').pending.always_allow_label, 'Always allow')
  // An older server, a "true" that isn't true, and a question: nothing offered.
  for (const pending of [
    { id: 'run-7', kind: 'approval', prompt: 'x' },
    { id: 'run-7', kind: 'approval', prompt: 'x', always_allow: 'true' },
    { id: 'q1', kind: 'question', prompt: 'x', options: [], always_allow: true },
  ]) {
    const p = C.conversationFrom({ bot_id: 'manager', messages: [], pending }, 'manager').pending
    assert.ok(!('always_allow' in p) && !('always_allow_label' in p), JSON.stringify(pending))
  }
  assert.equal(C.alwaysAllowFrom({ kind: 'approval', always_allow: true, always_allow_label: 'x'.repeat(200) }).always_allow_label.length, 60)

  const state = widgetStateFrom(fixture)
  const proposing = widgetStateFrom({ ...fixture, manager: { ...fixture.manager, state: { ...fixture.manager.state, waiting: 'approval' } } })
  assert.deepEqual(C.decisionFrom({ bot_id: 'manager', decision: 'always_allow', pending_id: 'run-7' }, proposing), {
    botId: 'manager', path: '/desktop/widget/bots/manager/approval', body: { pending_id: 'run-7', decision: 'always_allow' },
  })
  assert.equal(C.decisionFrom({ bot_id: LIN, decision: 'always_allow' }, state), null, 'a bot\'s plan has no rule to save')
})
