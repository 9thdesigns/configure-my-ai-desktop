// The Manager's reply, streamed to the island (reply-stream.js): the SSE
// frames, the reply as it grows, and every way the stream can fail — each of
// which hands the reply back to the poll rather than losing it.

const test = require('node:test')
const assert = require('node:assert/strict')
const { streamPath, createSseParser, createReplyStream } = require('../src/reply-stream')

const THREAD = 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d'
const frame = (name, data) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`

test('the path: the thread, and the resume point only for a message we have', () => {
  assert.equal(streamPath('manager', { conversationId: THREAD }), `/desktop/widget/bots/manager/stream?conversation_id=${THREAD}`)
  assert.equal(streamPath('manager', { conversationId: THREAD, messageId: '42', after: 17 }), `/desktop/widget/bots/manager/stream?conversation_id=${THREAD}&message_id=42&after=17`)
  assert.equal(streamPath('manager', {}), null, 'no thread, no stream')
  assert.equal(streamPath('../x', { conversationId: THREAD }), null)
  assert.equal(streamPath('manager', { conversationId: 'a b&c=d' }), null, 'only a plain id goes into the query')
})

test('the parser: frames across chunk borders, CRLF, keepalives, bad JSON dropped', () => {
  const seen = []
  const p = createSseParser((name, data) => seen.push([name, data]))
  const wire = frame('status', { state: 'thinking' }) + ': keepalive\n\n' + frame('delta', { message_id: 'm1', text: 'Hi', offset: 2 })
  for (let i = 0; i < wire.length; i += 7) p.push(wire.slice(i, i + 7))
  p.push('event: delta\r\ndata: {bad\r\n\r\n')
  p.push('event: done\r\ndata: {"content":"Hi"}\r\n\r\n')
  p.push('data: {"x":1}\n\n') // no event name
  p.push('event: ping\n\n') // no data is fine
  assert.deepEqual(seen, [['status', { state: 'thinking' }], ['delta', { message_id: 'm1', text: 'Hi', offset: 2 }], ['done', { content: 'Hi' }], ['ping', {}]])
})

// A scripted transport: each open() is one connection the test drives.
function rig (options = {}) {
  const calls = []
  const log = { updates: [], done: [], fallback: [], paths: [] }
  let clock = 1000
  const timers = []
  const stream = createReplyStream({
    open: (input) => {
      const conn = { input, closed: false, status: (s) => input.onStatus(s), data: (s) => input.onChunk(s), end: () => input.onEnd(), close () { this.closed = true } }
      calls.push(conn)
      log.paths.push(input.path)
      return conn
    },
    onUpdate: (r) => log.updates.push({ ...r }),
    onDone: (r) => log.done.push(r),
    onFallback: (r) => log.fallback.push(r),
    now: () => clock,
    setTimeoutFn: (fn, ms) => { const t = { fn, ms }; timers.push(t); return t },
    clearTimeoutFn: (t) => { if (t) t.cleared = true },
    ...options,
  })
  return { stream, calls, log, timers, advance: (ms) => { clock += ms }, fire: () => { const t = timers.filter((x) => !x.cleared).pop(); t.cleared = true; t.fn() } }
}

test('beats arrive as the server writes them, then done; nothing is polled', () => {
  const r = rig()
  assert.equal(r.stream.start({ botId: 'manager', conversationId: THREAD }), true)
  assert.equal(r.calls.length, 1)
  r.calls[0].status(200)
  r.calls[0].data(frame('status', { state: 'thinking' }))
  assert.deepEqual(r.log.updates, [])
  r.calls[0].data(frame('delta', { message_id: '9', text: 'On it.', offset: 6 }))
  r.calls[0].data(frame('delta', { message_id: '9', text: '\n\nDone.', offset: 13 }))
  assert.deepEqual(r.log.updates.map((u) => u.body), ['On it.', 'On it.\n\nDone.'], 'each beat is just added, as it comes')
  assert.equal(r.log.updates[0].id, '9')
  r.calls[0].data(frame('done', { message_id: '9', state: 'complete', content: 'On it.\n\nDone.' }))
  assert.deepEqual(r.log.done, [{ id: '9', body: 'On it.\n\nDone.', state: 'complete', error: null }])
  assert.equal(r.stream.active(), false)
  assert.equal(r.calls[0].closed, true)
  assert.deepEqual(r.log.fallback, [])
})

test('the server restarting the body from zero replaces it, never doubles it', () => {
  const r = rig()
  r.stream.start({ botId: 'manager', conversationId: THREAD })
  r.calls[0].status(200)
  r.calls[0].data(frame('delta', { message_id: '9', text: 'First try', offset: 9 }))
  r.calls[0].data(frame('delta', { message_id: '9', text: 'Better', offset: 6 }))
  assert.deepEqual(r.log.updates.map((u) => u.body), ['First try', 'Better'])
})

test('the time box (timeout) and a dropped connection both resume from the offset', () => {
  const r = rig()
  r.stream.start({ botId: 'manager', conversationId: THREAD })
  r.calls[0].status(200)
  r.calls[0].data(frame('delta', { message_id: '9', text: 'Hello', offset: 5 }))
  r.calls[0].data(frame('timeout', { message_id: '9', offset: 5 }))
  assert.equal(r.calls.length, 2, 'reconnects at once on the server\'s time box')
  assert.equal(r.log.paths[1], `/desktop/widget/bots/manager/stream?conversation_id=${THREAD}&message_id=9&after=5`)
  r.calls[1].status(200)
  r.calls[1].data(frame('delta', { message_id: '9', text: ' there', offset: 11 }))
  assert.equal(r.log.updates.at(-1).body, 'Hello there')
  r.calls[1].end() // the wifi dropped
  assert.equal(r.calls.length, 2)
  r.fire()
  assert.equal(r.calls.length, 3)
  assert.match(r.log.paths[2], /message_id=9&after=11$/)
  r.calls[2].status(200)
  r.calls[2].data(frame('done', { message_id: '9', content: 'Hello there' }))
  assert.equal(r.log.done[0].body, 'Hello there')
  assert.deepEqual(r.log.fallback, [])
})

test('it cannot open (an older server 404, over the ceiling 503, signed out 401, offline 0): poll instead', () => {
  for (const status of [404, 503, 401, 0]) {
    const r = rig()
    r.stream.start({ botId: 'manager', conversationId: THREAD })
    r.calls[0].status(status)
    r.calls[0].end()
    assert.equal(r.log.fallback.length, 1, `status ${status}`)
    assert.equal(r.stream.active(), false)
    assert.equal(r.calls.length, 1, 'no reconnect storm')
  }
})

test('idle with nothing said falls back; idle after text is the end of the reply', () => {
  let r = rig()
  r.stream.start({ botId: 'manager', conversationId: THREAD })
  r.calls[0].status(200)
  r.calls[0].data(frame('status', { state: 'idle' }))
  assert.equal(r.log.fallback.length, 1)
  r = rig()
  r.stream.start({ botId: 'manager', conversationId: THREAD })
  r.calls[0].status(200)
  r.calls[0].data(frame('delta', { message_id: '9', text: 'Hi', offset: 2 }))
  r.calls[0].data(frame('status', { state: 'idle' }))
  assert.deepEqual(r.log.done.map((d) => d.body), ['Hi'])
})

test('repeated drops give up (poll), and the 2 minute deadline stops it', () => {
  let r = rig()
  r.stream.start({ botId: 'manager', conversationId: THREAD })
  for (let i = 0; i < 12 && r.log.fallback.length === 0; i++) {
    const c = r.calls.at(-1)
    c.status(200)
    c.end()
    if (r.log.fallback.length === 0) r.fire()
  }
  assert.equal(r.log.fallback.length, 1)
  assert.ok(r.calls.length <= 6)
  r = rig()
  r.stream.start({ botId: 'manager', conversationId: THREAD })
  r.calls[0].status(200)
  r.advance(121_000)
  r.calls[0].data(frame('timeout', { offset: 0 }))
  assert.equal(r.log.fallback.length, 1, 'past the deadline')
})

test('a stale connection says nothing after stop() or a new start()', () => {
  const r = rig()
  r.stream.start({ botId: 'manager', conversationId: THREAD })
  const old = r.calls[0]
  old.status(200)
  r.stream.start({ botId: 'manager', conversationId: THREAD })
  old.data(frame('delta', { message_id: '1', text: 'stale', offset: 5 }))
  old.data(frame('done', { message_id: '1', content: 'stale' }))
  assert.deepEqual([r.log.updates, r.log.done], [[], []])
  assert.equal(old.closed, true)
  r.stream.stop()
  r.calls[1].status(200)
  r.calls[1].data(frame('done', { message_id: '2', content: 'late' }))
  assert.deepEqual(r.log.done, [])
})

test('an error event hands over to the poll', () => {
  const r = rig()
  r.stream.start({ botId: 'manager', conversationId: THREAD })
  r.calls[0].status(200)
  r.calls[0].data(frame('error', { message: 'The stream stopped unexpectedly.' }))
  assert.equal(r.log.fallback.length, 1)
})
