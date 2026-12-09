// "Sign in again" on a Manager reply's notice (src/runtime-sign-in.js and
// widget-chat.js validNotice): only kind runtime_login_expired with a
// device; the page sees the line and the label, never the device; on this
// computer the CLI's own sign-in opens here, anywhere else the server starts
// it and the app window opens on its sign-in page (ours only).

const test = require('node:test')
const assert = require('node:assert/strict')
const chat = require('../src/widget-chat')
const composer = require('../src/island-composer')
const { createRuntimeSignIn, signInPageUrl } = require('../src/runtime-sign-in')

const NOTICE = { kind: 'runtime_login_expired', text: 'Your Claude login on Studio Mac expired', device_id: 42, machine: 'Studio Mac', runtime: 'claude_code', runtime_name: 'Claude', profile: 'work', action: { label: 'Sign in again' } }

test('a notice is kept only for its known kind, with a device and a line; the page sees no device', () => {
  assert.deepEqual(chat.validNotice(NOTICE), { kind: 'runtime_login_expired', text: 'Your Claude login on Studio Mac expired', device_id: '42', machine: 'Studio Mac', runtime: 'claude_code', runtime_name: 'Claude', profile: 'work', action: { label: 'Sign in again' } })
  assert.equal(chat.validNotice({ ...NOTICE, kind: 'something_new' }), null, 'an unknown kind is ignored')
  assert.equal(chat.validNotice({ ...NOTICE, device_id: '../x' }), null)
  assert.equal(chat.validNotice({ ...NOTICE, text: '' }), null)
  assert.equal(chat.validNotice({ ...NOTICE, action: null }).action, null)
  assert.equal(chat.validNotice(null), null)
  const c = chat.conversationFrom({ bot_id: 'manager', thread_id: 't1', messages: [
    { id: 1, role: 'user', body: 'Fix the build', notice: NOTICE },
    { id: 2, role: 'assistant', body: 'Answered here instead.', notice: NOTICE },
    { id: 3, role: 'assistant', body: 'Plain.' },
  ] }, 'manager')
  assert.deepEqual(c.messages.map((m) => Boolean(m.notice)), [false, true, false])
  assert.equal('notice' in c.messages[2], false, 'no key without one (an older server)')
  const page = chat.popoverConversation('manager', c, null)
  assert.deepEqual(page.messages[1].notice, { id: '2', kind: 'runtime_login_expired', text: 'Your Claude login on Studio Mac expired', label: 'Sign in again' })
  assert.doesNotMatch(JSON.stringify(page), /claude_code|"42"|work/)
  assert.equal(chat.noticeIn(c, '2').device_id, '42')
  assert.equal(chat.noticeIn(c, '3'), null)
  // The island: on the history line, and on a settled reply.
  const sent = { id: '1', body: 'Fix the build' }
  assert.deepEqual(composer.composerView({ conversation: c, sent }).reply.notice, page.messages[1].notice)
  assert.deepEqual(composer.composerView({ conversation: c, sent, live: { id: 'zz', body: 'Answered here instead.', streaming: false } }).reply.notice.id, '2')
  assert.equal(composer.composerView({ conversation: c, sent, live: { id: 'zz', body: 'Answered', streaming: true } }).reply.notice, undefined)
  assert.equal(composer.composerView({ conversation: c }).history[1].notice.text, 'Your Claude login on Studio Mac expired')
})

function rig ({ deviceId = '7', signIn = async () => ({}), answer = { status: 200, json: { sign_in_url: '/devices/42/sign-in' } } } = {}) {
  const calls = { signIn: [], login: [], opened: [], record: [] }
  const run = createRuntimeSignIn({
    agent: { status: async () => ({ deviceId }), signIn: async (o) => { calls.signIn.push(o); return signIn(o) } },
    feed: { runtimeLogin: async (id, o) => { calls.login.push([id, o]); return answer } },
    openInApp: (url) => calls.opened.push(url),
    record: (e) => calls.record.push(e),
  })
  return { run, calls }
}
const VALID = chat.validNotice(NOTICE)

test('this computer: the CLI sign-in opens here; nothing is posted and the app window stays', async () => {
  const { run, calls } = rig({ deviceId: '42' })
  assert.deepEqual(await run(VALID), { via: 'local', opened: false })
  assert.deepEqual(calls.signIn.map((o) => [o.runtime, o.profile]), [['claude_code', 'work']])
  assert.deepEqual([calls.login, calls.opened], [[], []])
  calls.signIn[0].onResult({ ok: true })
  assert.deepEqual(calls.record, [{ tool: 'sign_in_agent', target: 'Opens a terminal window to sign in claude_code', ok: true }])
})

test('this computer, but the window can\'t open: the sign-in page instead', async () => {
  const { run, calls } = rig({ deviceId: '42', signIn: async () => { throw new Error('no terminal') } })
  assert.deepEqual(await run(VALID), { via: 'web', opened: true })
  assert.deepEqual(calls.opened, ['https://configuremyai.com/devices/42/sign-in'])
  assert.equal(calls.record.at(-1).ok, false)
})

test('another computer: the server starts it, then the app window opens on its sign-in page (ours only)', async () => {
  const { run, calls } = rig({ deviceId: '7' })
  assert.deepEqual(await run(VALID), { via: 'web', opened: true })
  assert.deepEqual(calls.login, [['42', { runtime: 'claude_code', profile: 'work' }]])
  assert.deepEqual(calls.opened, ['https://configuremyai.com/devices/42/sign-in'])
  assert.deepEqual(calls.signIn, [])
  // No companion here at all: the same.
  const none = createRuntimeSignIn({ agent: { status: async () => { throw new Error('x') } }, feed: { runtimeLogin: async () => null }, openInApp: (u) => none.u = u })
  assert.deepEqual(await none(VALID), { via: 'web', opened: true })
  assert.equal(signInPageUrl('42', { json: { sign_in_url: 'https://evil.example/x' } }), 'https://configuremyai.com/devices/42/sign-in', 'not ours: our own page')
  assert.equal(signInPageUrl('42', { json: { sign_in_url: '/hosted/42' } }), 'https://configuremyai.com/hosted/42')
  assert.equal(signInPageUrl('42', null), 'https://configuremyai.com/devices/42/sign-in')
})
