// The island's Manager reply with action cards (chat-actions.js): the cards
// reach the page once the streamed reply settles (no urls), and Open sends
// main only the card's id: ours opens the app window on that page, anything
// else goes to the browser; an unknown id does nothing. Quick chat's
// channel does the same for the open chat.

const test = require('node:test')
const assert = require('node:assert/strict')
const fixture = require('./fixtures/widget.json')
const { widgetStateFrom } = require('../src/widget-state')
const { createPrefs } = require('../src/prefs')
const { conversationFrom } = require('../src/widget-chat')
const I = require('../src/island-window')
const { fakeElectron, fakeIpc, tick } = require('./helpers/fake-island')

const THREAD = 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d'
const frame = (name, data) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`
const SENT = { id: 'u1', role: 'user', body: 'Make a trading bot' }
const APP_URL = 'https://configuremyai.com/bots/7fbb822a'
const DOCS_URL = 'https://example.com/docs'
const REPLY = { id: 'db-9', role: 'assistant', body: 'The Trading Bot is ready.', actions: [
  { id: 4211, type: 'create_bot', title: 'Trading Bot', subtitle: 'Bot created', state: 'done', label: 'Open', target: { kind: 'url', url: APP_URL }, payload: {} },
  { id: 4213, type: 'web', title: 'Setup guide', subtitle: null, state: 'done', label: null, target: { kind: 'url', url: DOCS_URL }, payload: {} },
  { id: 4212, type: 'create_bot', title: 'Trading Bot', subtitle: null, state: 'proposed', label: 'Confirm', target: { kind: 'confirm', run_id: 4212 }, payload: {} },
] }
const convo = (messages) => conversationFrom({ bot_id: 'manager', thread_id: THREAD, messages, pending: null }, 'manager')

test('island: a settled reply shows its cards; Open goes to the app window (ours) or the browser (anything else)', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] })
  let replied = false
  const opened = []
  const links = []
  const store = { get: () => widgetStateFrom(fixture), onChange: () => () => {} }
  const streams = []
  const feed = {
    isSignedIn: () => true,
    conversation: async () => convo(replied ? [SENT, REPLY] : [SENT]),
    sendMessage: async () => convo([SENT]),
    openStream: (input) => { streams.push(input); return { close () {} } },
  }
  const electron = fakeElectron()
  const island = I.createIslandController({ store, prefs: createPrefs({ platform: 'darwin' }), feed, getMainWindow: () => null, openBot: (id, url) => opened.push([id, url]), openLink: (url) => links.push(url), platform: 'darwin', electron })
  const ipc = fakeIpc()
  island.registerIpc(ipc)
  island.sync()
  await tick()
  const win = electron.windows.at(-1)
  ipc.emit('cma-island:ready', win)
  ipc.emit('cma-island:compose', win)
  await tick()
  const last = () => win.sent.filter(([c]) => c === 'cma-island:composer').map(([, p]) => p).at(-1)
  await ipc.emit('cma-island:send', win, 'Make a trading bot')
  streams[0].onStatus(200)
  streams[0].onChunk(frame('delta', { message_id: '9', text: 'The Trading Bot is ready.', offset: 25 }))
  assert.equal(last().reply.actions, undefined, 'no cards while it streams')
  replied = true
  streams[0].onChunk(frame('done', { message_id: '9', state: 'complete', content: 'The Trading Bot is ready.' }))
  await tick()
  await tick()
  assert.deepEqual(last().reply.actions, [
    { id: '4211', title: 'Trading Bot', subtitle: 'Bot created', label: 'Open', app: true },
    { id: '4213', title: 'Setup guide', subtitle: null, label: 'Open', app: false },
  ])
  assert.doesNotMatch(JSON.stringify(win.sent), /bots\/7fbb822a|example\.com/, 'no url ever reaches the page')

  ipc.emit('cma-island:open-action', win, '4213')
  assert.deepEqual(links, [DOCS_URL])
  ipc.emit('cma-island:open-action', win, '4212')
  ipc.emit('cma-island:open-action', win, 'nope')
  ipc.emit('cma-island:open-action', win, { id: '4211' })
  assert.deepEqual(opened, [], 'a Confirm, an unknown id or junk opens nothing')
  ipc.emit('cma-island:open-action', win, '4211')
  assert.deepEqual(opened, [['manager', APP_URL]])
  island.destroy()
})

// A reply's notice (runtime_login_expired): the button sends the message
// id; main hands its validated notice to runtimeSignIn (runtime-sign-in.js),
// and closes the island when the app window opened.
test('island: "Sign in again" on a notice goes by message id to the notice main validated', async () => {
  const NOTICE = { kind: 'runtime_login_expired', text: 'Your Claude login on Studio Mac expired', device_id: 42, machine: 'Studio Mac', runtime: 'claude_code', runtime_name: 'Claude', profile: null, action: { label: 'Sign in again' } }
  const store = { get: () => widgetStateFrom(fixture), onChange: () => () => {} }
  const asked = []
  const feed = {
    isSignedIn: () => true,
    conversation: async () => convo([SENT, { id: 'm2', role: 'assistant', body: 'Answered on the web.', notice: NOTICE }, { id: 'm3', role: 'assistant', body: 'No button.', notice: { ...NOTICE, action: null } }]),
  }
  const electron = fakeElectron()
  const island = I.createIslandController({ store, prefs: createPrefs({ platform: 'darwin' }), feed, getMainWindow: () => null, openBot () {}, runtimeSignIn: async (n) => { asked.push(n); return { via: 'web', opened: true } }, platform: 'darwin', electron })
  const ipc = fakeIpc()
  island.registerIpc(ipc)
  island.sync()
  await tick()
  const win = electron.windows.at(-1)
  ipc.emit('cma-island:ready', win)
  ipc.emit('cma-island:compose', win)
  await tick()
  await tick()
  const last = win.sent.filter(([c]) => c === 'cma-island:composer').map(([, p]) => p).at(-1)
  assert.deepEqual(last.history.find((m) => m.id === 'm2').notice, { id: 'm2', kind: 'runtime_login_expired', text: 'Your Claude login on Studio Mac expired', label: 'Sign in again' })
  assert.doesNotMatch(JSON.stringify(win.sent), /claude_code/, 'the device details stay in main')
  for (const bad of ['m3', 'nope', 'u1', null]) ipc.emit('cma-island:notice-action', win, bad)
  assert.deepEqual(asked, [], 'no button, no notice, or junk: nothing')
  ipc.emit('cma-island:notice-action', win, 'm2')
  await tick()
  assert.deepEqual(asked.map((n) => [n.device_id, n.runtime, n.profile]), [['42', 'claude_code', null]])
  island.destroy()
})
