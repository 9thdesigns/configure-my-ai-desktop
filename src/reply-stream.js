'use strict'

// The Manager's reply to the island's composer, as it is written.
//
// The island sends with POST /desktop/widget/bots/manager/messages, which
// answers with the thread's id; it then opens
//
//   GET /desktop/widget/bots/manager/stream?conversation_id=<thread>[&message_id=&after=]
//
// (Server-Sent Events, the session cookie; Desktop::WidgetStreamsController in
// the Rails app, docs/desktop-widget.md → "Stream") and the reply lands as the
// server persists it — the same turn the web chat and the mobile app follow.
// Events: status, delta { message_id, text, offset }, done { message_id,
// content, state }, timeout { offset }, error { message }. A delta is whole
// finished beats, never a token, so the island shows each as it arrives.
//
// This file is the pure part (the frame parser and the state machine), tested
// without a network or Electron (test/reply-stream.test.js); the socket is
// widget-feed.js's electronStream, injected here as `open`.
//
// What it does when things go wrong:
//   - the stream can't open (404 on an older server, 503 over the stream
//     ceiling, 401, no network)        → `fallback`: the caller polls, as before
//   - it ends or drops mid-reply       → reconnect from the offset it has
//   - the server's time box (`timeout`) → reconnect from the offset it has
//   - idle with nothing said yet       → `fallback` (the turn hadn't started)
// It gives up (`fallback`) after MAX_RECONNECTS in a row without text, and
// stops for good at `deadline`.

const { validId } = require('./widget-state')

// The island shows the whole reply in a scrolling area (island.css
// .compose-lines), so this only guards against a runaway stream.
const MAX_REPLY = 12000
const MAX_RECONNECTS = 4
const RECONNECT_MS = [250, 750, 1500, 3000]

const streamPath = (botId, { conversationId, messageId = null, after = 0 } = {}) => {
  const bot = validId(botId)
  const thread = validId(conversationId)
  if (!bot || !thread) return null
  const message = validId(messageId)
  const offset = Math.max(0, Math.trunc(Number(after)) || 0)
  const query = [`conversation_id=${encodeURIComponent(thread)}`]
  if (message) query.push(`message_id=${encodeURIComponent(message)}`, `after=${offset}`)
  return `/desktop/widget/bots/${encodeURIComponent(bot)}/stream?${query.join('&')}`
}

// SSE frames ("event: name\ndata: json\n\n", ": comment" keepalives) out of
// arbitrary chunks. Bad JSON and unknown shapes are dropped.
function createSseParser (onEvent) {
  let buffer = ''
  return {
    push (chunk) {
      buffer += String(chunk).replace(/\r\n?/g, '\n')
      if (buffer.length > 1_000_000) { buffer = ''; return }
      let at
      while ((at = buffer.indexOf('\n\n')) >= 0) {
        const frame = buffer.slice(0, at)
        buffer = buffer.slice(at + 2)
        let name = null
        const data = []
        for (const line of frame.split('\n')) {
          if (line.startsWith('event:')) name = line.slice(6).trim()
          else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''))
        }
        if (!name || !/^[a-z_]{1,24}$/.test(name)) continue
        let payload = {}
        if (data.length) {
          try { payload = JSON.parse(data.join('\n')) } catch { continue }
        }
        if (payload && typeof payload === 'object' && !Array.isArray(payload)) onEvent(name, payload)
      }
    },
  }
}

const clip = (text) => (text.length <= MAX_REPLY ? text : `${text.slice(0, MAX_REPLY - 1)}…`)

// open({ path, onStatus, onChunk, onEnd }) → { close() }; onStatus(httpStatus)
// first (0 = never connected), then onChunk(string)s, then onEnd().
function createReplyStream ({ open, onUpdate, onDone, onFallback, now = Date.now, setTimeoutFn = setTimeout, clearTimeoutFn = clearTimeout, deadlineMs = 120_000 }) {
  let handle = null
  let timer = null
  let conversationId = null
  let botId = null
  let deadline = 0
  let live = null // { id, body } the reply so far
  let offset = 0
  let reconnects = 0
  let closed = true
  let gen = 0

  const stop = () => {
    closed = true
    gen++
    clearTimeoutFn(timer)
    timer = null
    try { handle?.close() } catch {}
    handle = null
  }

  function fail () {
    // Whatever was streamed stays; the caller takes over from here.
    stop()
    onFallback(live)
  }

  function finish (event) {
    const content = typeof event.content === 'string' && event.content ? event.content : live?.body || ''
    const id = validId(event.message_id) || live?.id || null
    stop()
    onDone({ id, body: clip(content.trim()), state: typeof event.state === 'string' ? event.state : 'complete', error: typeof event.error === 'string' ? event.error : null })
  }

  function onEvent (event, payload, mine) {
    if (mine !== gen || closed) return
    switch (event) {
      case 'delta': {
        const id = validId(payload.message_id)
        const text = typeof payload.text === 'string' ? payload.text : ''
        const total = Math.trunc(Number(payload.offset))
        if (!id || !text) return
        // The whole body again (offset == its length): another message, or the
        // server restarting from zero. Otherwise it continues what we have.
        const fresh = !live || live.id !== id || (Number.isFinite(total) && total - text.length === 0)
        live = { id, body: clip(fresh ? text : live.body + text) }
        offset = Number.isFinite(total) ? total : (fresh ? text.length : offset + text.length)
        reconnects = 0
        onUpdate(live)
        return
      }
      case 'done': return finish(payload)
      case 'status':
        if (payload.state === 'idle') {
          // Nothing running and nothing said: the turn hadn't started (or it is over).
          if (live) return finish({ message_id: live.id, content: live.body })
          return fail()
        }
        return
      case 'timeout':
        offset = Math.max(offset, Math.trunc(Number(payload.offset)) || 0)
        return reconnect(0)
      case 'error': return fail()
    }
  }

  function connect () {
    if (closed) return
    const mine = ++gen
    const path = streamPath(botId, { conversationId, messageId: live?.id, after: offset })
    if (!path) return fail()
    const parser = createSseParser((event, payload) => onEvent(event, payload, mine))
    let opened = false
    handle = open({
      path,
      onStatus: (status) => {
        if (mine !== gen || closed) return
        if (status === 200) { opened = true; return }
        // 404 (an older server), 503 (over the ceiling), 401, 0: poll instead.
        fail()
      },
      onChunk: (chunk) => { if (mine === gen && !closed) parser.push(chunk) },
      onEnd: () => {
        if (mine !== gen || closed) return
        // Hung up without done: a drop or the time box. Pick up where we were.
        if (opened) reconnect(RECONNECT_MS[Math.min(reconnects, RECONNECT_MS.length - 1)])
        else fail()
      },
    })
  }

  function reconnect (delay) {
    if (closed) return
    if (now() > deadline) return fail()
    if (delay > 0 && ++reconnects > MAX_RECONNECTS) return fail()
    gen++
    try { handle?.close() } catch {}
    handle = null
    clearTimeoutFn(timer)
    timer = delay > 0 ? setTimeoutFn(connect, delay) : null
    if (delay <= 0) connect()
  }

  return {
    // Follow the reply to what was just sent in this thread.
    start ({ botId: bot, conversationId: thread }) {
      stop()
      botId = bot
      conversationId = thread
      live = null
      offset = 0
      reconnects = 0
      deadline = now() + deadlineMs
      closed = false
      if (!streamPath(botId, { conversationId })) return false
      connect()
      return true
    },
    stop,
    active: () => !closed,
    current: () => live,
  }
}

module.exports = { streamPath, createSseParser, createReplyStream, MAX_RECONNECTS }
