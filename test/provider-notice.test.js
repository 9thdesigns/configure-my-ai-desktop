// The recovery card (batch 2108 C1/C4, src/provider-notice.js): what main
// keeps from the server's provider_failure notice, what a page sees, and
// how main runs the actions.

const test = require('node:test')
const assert = require('node:assert/strict')
const P = require('../src/provider-notice')
const chat = require('../src/widget-chat')
const { createWidgetStore, createWidgetFeed } = require('../src/widget-feed')

const NOTICE = {
  kind: 'provider_failure',
  code: 'login_expired',
  failed: { credential_id: 'cred-claude', name: 'Claude on claude-9th-local', provider: 'anthropic', device_id: 'dev-9', machine: 'claude-9th-local' },
  answered_on: { credential_id: 'cma', name: 'Configure My AI', model: 'CMA Standard' },
  text: 'Your Claude login on claude-9th-local expired.',
  note: 'Configure My AI answered this one.',
  actions: [
    { id: 'sign_in', label: 'Sign in again', primary: true },
    { id: 'switch', label: 'Switch to OpenAI', credential_id: 'cred-openai' },
    { id: 'use_cma', label: 'Use Configure My AI' },
    { id: 'retry', label: 'Retry' },
    { id: 'manage', label: 'Manage providers', href: '/credentials' },
  ],
  resolved: false,
  device_id: 'dev-9',
  runtime: 'claude_code',
  profile: '9th',
}

test('main keeps the notice, its buttons and hrefs; a page sees words, ids and labels only', () => {
  const n = chat.validNotice(NOTICE)
  assert.equal(n.code, 'login_expired')
  assert.deepEqual(n.actions.map((a) => a.id), ['sign_in', 'switch', 'use_cma', 'retry', 'manage'])
  assert.equal(n.actions[1].credential_id, 'cred-openai')
  assert.deepEqual(n.actions[4].href, { url: 'https://configuremyai.com/credentials', app: true })
  assert.equal(n.device_id, 'dev-9')
  const page = chat.rendererMessage({ id: 'm1', role: 'assistant', body: 'Hi', notice: n }).notice
  assert.deepEqual(page, {
    id: 'm1', kind: 'provider_failure', code: 'login_expired', text: NOTICE.text, note: NOTICE.note, compact: false,
    actions: [{ id: 'sign_in', label: 'Sign in again', primary: true }, { id: 'switch', label: 'Switch to OpenAI', primary: false }, { id: 'use_cma', label: 'Use Configure My AI', primary: false }],
  })
  assert.ok(!JSON.stringify(page).match(/cred-|dev-9|credentials/), 'no ids or hrefs reach a page')
  // A repeat: the primary alone, on one line.
  assert.deepEqual(P.rendererProviderNotice('m2', { ...n, compact: true }).actions, [{ id: 'sign_in', label: 'Sign in again', primary: true }])
  // C1 keeps a machine's expired login on the older kind, with the new
  // fields beside the legacy ones: it is the card, and sign-in still has
  // its device.
  const legacyKind = chat.validNotice({ ...NOTICE, kind: 'runtime_login_expired', action: { label: 'Sign in again' }, actions: [...NOTICE.actions, { id: 'switch_back', label: 'Switch back to Claude' }] })
  assert.equal(legacyKind.kind, 'provider_failure')
  assert.equal(legacyKind.device_id, 'dev-9')
  assert.ok(legacyKind.actions.some((a) => a.id === 'switch_back'))
  // A provider_failure without a known code is nothing; the older one-line
  // notice (no code) still works.
  assert.equal(chat.validNotice({ ...NOTICE, code: undefined }), null)
  assert.equal(chat.validNotice({ kind: 'runtime_login_expired', device_id: '42', text: 'Your Claude login expired', action: { label: 'Sign in again' } }).action.label, 'Sign in again')
})

test('never a terminal command; unknown codes, actions and foreign hrefs are dropped', () => {
  const n = P.validProviderNotice({ ...NOTICE, text: 'Your Claude login expired. Run cma-agent runtimes:login --runtime claude_code to fix it.' })
  assert.equal(n.text, 'Your Claude login expired.')
  assert.equal(P.validProviderNotice({ ...NOTICE, code: 'mystery' }), null)
  const odd = P.validProviderNotice({ ...NOTICE, actions: [{ id: 'rm_rf', label: 'x' }, { id: 'fix_key', label: 'Update key', href: 'https://evil.example/edit' }, { id: 'fix_funds', label: 'Open billing', href: 'https://console.anthropic.com/settings/billing' }, { id: 'fix_funds', label: 'again' }] })
  assert.deepEqual(odd.actions.map((a) => [a.id, a.href && a.href.app]), [['fix_funds', false]], 'only a billing page may leave the app; a foreign edit link is no button')
  assert.equal(P.validHref('javascript:alert(1)', 'fix_funds'), null)
  assert.equal(P.validHref('/credentials/7/edit', 'fix_key').url, 'https://configuremyai.com/credentials/7/edit')
})

test('main runs each action with what it validated: the shell sign-in, a page, or the server', async () => {
  const n = P.validProviderNotice(NOTICE)
  const log = []
  const perform = P.createNoticeActions({
    runtimeSignIn: async (notice) => { log.push(['signIn', notice.device_id, notice.runtime, notice.profile]); return { via: 'local', opened: false } },
    providerAction: async (id, body) => { log.push(['post', id, body]); return body.id === 'retry' ? { status: 422, json: { error: 'Claude is still not answering.' } } : { status: 200, json: { bot_id: 'manager', messages: [], open_url: 'https://evil.example/x' } } },
    openInApp: (url) => log.push(['app', url]),
    openLink: (url) => log.push(['browser', url]),
    conversationFrom: (json) => ({ bot_id: json.bot_id }),
  })
  assert.deepEqual(await perform({ botId: 'manager', messageId: 'm1', notice: n, actionId: 'sign_in' }), { ok: true, opened: false })
  const switched = await perform({ botId: 'manager', messageId: 'm1', notice: n, actionId: 'switch' })
  assert.deepEqual(switched, { ok: true, conversation: { bot_id: 'manager' } })
  assert.deepEqual(await perform({ botId: 'manager', messageId: 'm1', notice: n, actionId: 'retry' }), { ok: false, error: 'Claude is still not answering.' })
  assert.deepEqual(await perform({ botId: 'manager', messageId: 'm1', notice: n, actionId: 'manage' }), { ok: true, opened: true })
  // C2's answer: the updated notice and the thread's provider, no messages:
  // ok, with no conversation, so the window refetches it.
  const c2 = P.createNoticeActions({ providerAction: async () => ({ status: 200, json: { notice: { kind: 'provider_failure' }, conversation: { credential_id: 'cma', name: 'Configure My AI' } } }), conversationFrom: () => ({ bot_id: 'wrong' }) })
  assert.deepEqual(await c2({ botId: 'manager', messageId: 'm1', notice: n, actionId: 'use_cma' }), { ok: true })
  assert.equal((await perform({ botId: 'manager', messageId: 'm1', notice: n, actionId: 'wake' })).ok, false, 'not offered on this card')
  assert.deepEqual(log, [
    ['signIn', 'dev-9', 'claude_code', '9th'],
    ['post', 'm1', { id: 'switch', credential_id: 'cred-openai' }],
    ['post', 'm1', { id: 'retry' }],
    ['app', 'https://configuremyai.com/credentials'],
  ], 'a foreign open_url is never opened')
})

test('the feed posts the action to the message\'s own path, with main\'s body only', async () => {
  const calls = []
  const feed = createWidgetFeed({ store: createWidgetStore(), request: async (req) => { calls.push(req); return req.method === 'GET' ? { status: 401 } : { status: 200, json: {} } } })
  await feed.providerAction('m1', { id: 'use_cma', credential_id: 'x', extra: 'nope' })
  assert.deepEqual(calls.find((c) => c.method === 'POST'), { method: 'POST', path: '/desktop/widget/messages/m1/provider_actions', body: { id: 'use_cma', credential_id: 'x' }, csrfToken: null })
  assert.equal(await feed.providerAction('../x', { id: 'retry' }), null)
})
