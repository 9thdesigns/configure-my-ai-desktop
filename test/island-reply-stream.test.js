// The island composer follows the Manager's reply over the stream (reply-stream.js)
// instead of polling for it and typing it out: what arrives is shown as it
// arrives, and the poll only takes over when the stream can't open.

const test = require('node:test')
const assert = require('node:assert/strict')
const fixture = require('./fixtures/widget.json')
const { widgetStateFrom } = require('../src/widget-state')
const { createPrefs } = require('../src/prefs')
const I = require('../src/island-window')
const C = require('../src/island-composer')
const { fakeElectron, fakeIpc, tick } = require('./helpers/fake-island')

const THREAD = 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d'
const frame = (name, data) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`
const convo = (messages) => ({ bot_id: 'manager', url: null, conversation_id: THREAD, messages, pending: null })
const SENT = { id: 'u1', role: 'user', body: 'Plan my week', created_at: null }

test('the composer view: a streaming reply is the reply, under one id, whatever the refetched conversation says', () => {
  const sent = { id: 'u1', body: 'Plan my week' }
  const conversation = convo([SENT, { id: 'other-id', role: 'assistant', body: 'Full reply.' }])
  const view = (live) => C.composerView({ manager: null, conversation, sent, awaiting: true, live })
  assert.deepEqual(view({ id: '9', body: 'On it.', streaming: true }).reply, { id: '9', body: 'On it.', streaming: true })
  assert.deepEqual(view({ id: '9', body: 'On it.\n\nDone.', streaming: false }).reply, { id: '9', body: 'On it.\n\nDone.', streaming: false }, 'settled, the same id: no second reveal')
  assert.equal(view(null).reply.body, 'Full reply.', 'no stream: the fetched reply, as before')
  assert.equal(view({ id: '9', body: '', streaming: true }).reply.body, 'Full reply.')
})

async function setup ({ openStream, conversation }) {
  const store = { get: () => widgetStateFrom(fixture), onChange: () => () => {} }
  const calls = { conversation: 0, send: 0, streams: [] }
  const feed = {
    isSignedIn: () => true,
    conversation: async () => { calls.conversation++; return conversation() },
    sendMessage: async () => { calls.send++; return convo([SENT]) },
    openStream: (input) => { calls.streams.push(input); return openStream ? openStream(input) : { close () {} } },
  }
  const electron = fakeElectron()
  const island = I.createIslandController({ store, prefs: createPrefs({ platform: 'darwin' }), feed, getMainWindow: () => null, openBot () {}, platform: 'darwin', electron })
  const ipc = fakeIpc()
  island.registerIpc(ipc)
  island.sync()
  await tick()
  const win = electron.windows.at(-1)
  ipc.emit('cma-island:ready', win)
  ipc.emit('cma-island:compose', win)
  await tick()
  const composers = () => win.sent.filter(([c]) => c === 'cma-island:composer').map(([, p]) => p)
  return { island, ipc, win, calls, composers, last: () => composers().at(-1), send: (text) => ipc.emit('cma-island:send', win, text) }
}

test('live: a send opens the stream on the thread it got back; each beat shows as it comes; done settles it; nothing polls', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] })
  const { island, calls, last, send } = await setup({ conversation: () => convo([SENT, { id: 'db-9', role: 'assistant', body: 'On it.\n\nDone.' }]) })
  assert.equal(await send('Plan my week'), true)
  assert.equal(calls.streams.length, 1)
  assert.equal(calls.streams[0].path, `/desktop/widget/bots/manager/stream?conversation_id=${THREAD}`)
  assert.deepEqual([last().awaiting, last().reply], [true, null], 'the dots until the first beat')

  const open = calls.streams[0]
  open.onStatus(200)
  open.onChunk(frame('delta', { message_id: '9', text: 'On it.', offset: 6 }))
  assert.deepEqual([last().awaiting, last().reply], [true, { id: '9', body: 'On it.', streaming: true }])
  open.onChunk(frame('delta', { message_id: '9', text: '\n\nDone.', offset: 13 }))
  assert.equal(last().reply.body, 'On it.\n\nDone.')
  const before = calls.conversation
  t.mock.timers.tick(10_000)
  assert.equal(calls.conversation, before, 'no poll while it streams')

  open.onChunk(frame('done', { message_id: '9', state: 'complete', content: 'On it.\n\nDone.' }))
  await tick()
  assert.deepEqual([last().awaiting, last().reply.streaming, last().reply.id], [false, false, '9'])
  assert.equal(calls.conversation, before + 1, 'one refetch at the end, for the lines above the next send')
  island.destroy()
})

test('fallback: a stream that cannot open (404 / 503) hands the reply to the poll, which still lands it', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] })
  let replied = false
  const { island, calls, last, send } = await setup({ conversation: () => convo(replied ? [SENT, { id: 'db-9', role: 'assistant', body: 'All set.' }] : [SENT]) })
  await send('Plan my week')
  calls.streams[0].onStatus(503)
  calls.streams[0].onEnd()
  assert.equal(last().awaiting, true)
  t.mock.timers.tick(1600)
  await tick()
  assert.equal(last().awaiting, true, 'not there yet')
  replied = true
  t.mock.timers.tick(1600)
  await tick()
  await tick()
  assert.deepEqual([last().awaiting, last().reply.body, last().reply.streaming], [false, 'All set.', undefined])
  island.destroy()
})

test('fallback: no streaming transport at all behaves the same', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] })
  const { island, calls, last, send } = await setup({ conversation: () => convo([SENT, { id: 'db-9', role: 'assistant', body: 'Hi.' }]) })
  await send('Plan my week')
  // The way a missing transport answers (main: never connected).
  calls.streams[0].onStatus(0)
  calls.streams[0].onEnd()
  t.mock.timers.tick(1600)
  await tick()
  await tick()
  assert.equal(last().reply.body, 'Hi.')
  island.destroy()
})
