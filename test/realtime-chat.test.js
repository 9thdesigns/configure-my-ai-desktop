// The dock's open chat, the island's Manager thread and the main window stay
// in step: any desktop_widget ping on the cable (with or without a reason or
// a chat's ids) refetches the chat that is open in the dock and in the island
// — once for a burst, one fetch at a time, stale answers dropped — and a send
// from one of them tells the other. Nothing here reloads the main window.

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const fixture = require('./fixtures/widget.json')
const { widgetStateFrom, dockBots } = require('../src/widget-state')
const { createPrefs } = require('../src/prefs')
const W = require('../src/widget-window')
const I = require('../src/island-window')
const C = require('../src/widget-cable')
const composer = require('../src/island-composer')
const island = require('./helpers/fake-island')

const tick = () => new Promise((resolve) => setImmediate(resolve))
const state = widgetStateFrom(fixture)
const [MANAGER, ADA] = dockBots(state).map((b) => b.id)
const THREAD = 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d'
const OTHER_THREAD = 'b2c3d4e5-f6a7-4b8c-9d0e-1f2a3b4c5d6e'
const msg = (id, role, body) => ({ id, role, body, created_at: null })
const convo = (botId, messages, conversationId = THREAD) => ({ bot_id: botId, url: null, conversation_id: conversationId, messages, pending: null })

// --- The cable: every ping is also a chat ping -------------------------------

const STREAM = 'ImRlc2t0b3Bfd2lkZ2V0OjEyMyI=--0123456789abcdef0123456789abcdef01234567'
const frame = (message) => JSON.stringify({ identifier: C.identifierFor(STREAM), message })
const ping = (attrs) => `<turbo-stream action="replace" target="desktop_widget"><template><meta name="desktop_widget" content="refresh"${attrs ? ` ${attrs}` : ''}></template></turbo-stream>`

const named = ({ seat = 'manager', conversation = THREAD, role = 'user' } = {}) =>
  `data-reason="threads" data-seat="${seat}" data-conversation-id="${conversation}" data-role="${role}"`

test('the ping: still "threads", and it may name the conversation — seat, conversation, role; the old shapes read as before', () => {
  assert.deepEqual(C.classify(frame(ping(named())), STREAM), { kind: 'threads', chat: { chatId: THREAD, botId: 'manager', role: 'user' } })
  assert.deepEqual(C.classify(frame(ping(named({ seat: ADA, role: 'assistant' }))), STREAM).chat, { chatId: THREAD, botId: ADA, role: 'assistant' })
  assert.deepEqual(C.classify(frame(ping(`data-reason="needs" data-conversation-id="${THREAD}"`)), STREAM), { kind: 'refetch', reason: 'needs', chat: { chatId: THREAD, botId: null, role: null } })
  assert.deepEqual(C.classify(frame(ping(named({ seat: 'no good; drop', conversation: 'x'.repeat(65), role: 'tool' }))), STREAM), { kind: 'threads' }, 'what is not an id is no id: an unknown chat')
  assert.equal(C.classify(frame(ping(named({ role: 'system' }))), STREAM).chat.role, null)
  assert.deepEqual(C.classify(frame(ping(`${named()} data-user-id="42" data-message-id="m-9"`)), STREAM).chat, { chatId: THREAD, botId: 'manager', role: 'user' }, 'nothing else is read')
  assert.deepEqual(C.classify(frame(`${ping('data-reason="threads"')}<turbo-stream action="replace" target="badge"><template><meta data-conversation-id="${THREAD}"></template></turbo-stream>`), STREAM), { kind: 'threads' }, 'only the element aimed at desktop_widget is read')
  assert.deepEqual(C.classify(frame(ping('data-reason="threads"')), STREAM), { kind: 'threads' }, 'the bare ping (an older server, a private conversation)')
  assert.deepEqual(C.classify(frame(ping('data-reason="seats"')), STREAM), { kind: 'refetch', reason: 'seats' })
  assert.deepEqual(C.classify(frame(ping('data-reason="chat"')), STREAM), { kind: 'refetch', reason: 'chat' }, 'no reason of its own: an unknown one is the full refresh, as before')
  assert.deepEqual(C.classify(frame(ping('')), STREAM), { kind: 'refetch' })
})

function cableHarness () {
  const sockets = []
  class FakeSocket {
    constructor () { this.sent = []; sockets.push(this) }
    send (data) { this.sent.push(data) }
    close () {}
    server (data) { this.onmessage({ data: typeof data === 'string' ? data : JSON.stringify(data) }) }
  }
  let now = 0
  let queue = []
  const timers = {
    setTimeout: (fn, ms) => { const t = { fn, at: now + ms }; queue.push(t); return t },
    clearTimeout: (t) => { queue = queue.filter((q) => q !== t) },
  }
  const advance = (ms) => {
    now += ms
    for (;;) {
      const due = queue.filter((t) => t.at <= now).sort((a, b) => a.at - b.at)[0]
      if (!due) break
      queue = queue.filter((t) => t !== due)
      due.fn()
    }
  }
  const seen = { refetch: 0, threads: 0, chats: [] }
  const cable = C.createCable({ WebSocketImpl: FakeSocket, getCookieHeader: async () => 'c=1', onRefetch: () => seen.refetch++, onThreads: () => seen.threads++, onChat: (p) => seen.chats.push(p), timers, random: () => 0.5 })
  return { sockets, cable, advance, seen }
}

test('the cable: every desktop_widget ping says a chat may have moved — the old shape, each reason, the named message, and once on (re)connect', async () => {
  const { sockets, cable, advance, seen } = cableHarness()
  cable.setStream(STREAM)
  await tick()
  const ws = sockets[0]
  ws.server({ type: 'welcome' })
  ws.server({ type: 'confirm_subscription' })
  assert.equal(cable.state(), 'live')
  assert.deepEqual(seen.chats, [{ reason: 'connected', chatId: null, botId: null, role: null }], 'whatever was said while we were away')
  advance(300)
  assert.equal(seen.refetch, 1)

  ws.server(frame(ping('')))
  assert.deepEqual(seen.chats.at(-1), { reason: null, chatId: null, botId: null, role: null }, 'the old ping, no reason')
  ws.server(frame(ping('data-reason="threads"')))
  assert.deepEqual(seen.chats.at(-1), { reason: 'threads', chatId: null, botId: null, role: null })
  assert.equal(seen.threads, 1, 'and the recents card as before')
  ws.server(frame(ping('data-reason="needs"')))
  assert.deepEqual(seen.chats.at(-1), { reason: 'needs', chatId: null, botId: null, role: null })
  advance(300)
  assert.equal(seen.refetch, 2, 'the two widget.json pings, debounced into one')

  ws.server(frame(ping(named({ seat: ADA, role: 'assistant' }))))
  assert.deepEqual(seen.chats.at(-1), { reason: 'threads', chatId: THREAD, botId: ADA, role: 'assistant' })
  advance(300)
  assert.deepEqual([seen.refetch, seen.threads], [2, 2], 'a message ping is a threads ping: the card, never widget.json')

  ws.server({ type: 'ping', message: 1 })
  ws.server(frame('<turbo-stream action="replace" target="badge"></turbo-stream>'))
  assert.equal(seen.chats.length, 5, 'a heartbeat or another target is not a chat ping')
  cable.stop()
})

// --- The dock's open chat -----------------------------------------------------

function widgetElectron () {
  const laptop = { id: 1, bounds: { x: 0, y: 0, width: 1512, height: 982 }, workArea: { x: 0, y: 37, width: 1512, height: 945 } }
  const windows = []
  class BrowserWindow {
    constructor (opts) {
      this.bounds = { x: 0, y: 0, width: opts.width, height: opts.height }
      this.listeners = {}
      this.destroyed = false
      this.sent = []
      const self = this
      this.webContents = { send: (channel, payload) => self.sent.push([channel, payload]), on () {}, setWindowOpenHandler () {}, getURL: () => self.url }
      windows.push(this)
    }

    on (e, f) { (this.listeners[e] ||= []).push(f) }
    once (e, f) { this.on(e, f) }
    emit (e) { for (const f of this.listeners[e] || []) f() }
    loadFile (file) { this.url = require('node:url').pathToFileURL(file).href; setImmediate(() => this.emit('ready-to-show')) }
    setBounds (b) { this.bounds = { ...this.bounds, ...b } }
    getBounds () { return { ...this.bounds } }
    isDestroyed () { return this.destroyed }
    isVisible () { return true }
    showInactive () {}
    destroy () { this.destroyed = true; this.emit('closed') }
    setAlwaysOnTop () {}
    setVisibleOnAllWorkspaces () {}
    setIgnoreMouseEvents () {}
    setFocusable () {}
    focus () {}
    blur () {}
  }
  const screen = { getAllDisplays: () => [laptop], getPrimaryDisplay: () => laptop, getDisplayMatching: () => laptop, getCursorScreenPoint: () => ({ x: -1, y: -1 }), on () {}, removeListener () {} }
  const session = { fromPartition: () => ({ setPermissionRequestHandler () {}, setPermissionCheckHandler () {} }) }
  return { BrowserWindow, screen, session, windows }
}

function widgetIpc () {
  const handlers = {}
  return {
    on: (ch, fn) => { handlers[ch] = fn },
    handle: (ch, fn) => { handlers[ch] = fn },
    emit: (ch, win, payload) => handlers[ch]({ sender: win.webContents, senderFrame: { url: win.url } }, payload),
  }
}

// A feed whose conversation answers are resolved by the test, in any order.
function widgetFeed () {
  const feed = {
    asked: [],
    waiting: [],
    sends: [],
    sendAnswer: null,
    isSignedIn: () => true,
    setFocus: async () => {},
    conversation (botId, conversationId) {
      feed.asked.push([botId, conversationId || null])
      return new Promise((resolve) => feed.waiting.push(resolve))
    },
    async sendMessage (input) { feed.sends.push(input); return typeof feed.sendAnswer === 'function' ? feed.sendAnswer() : feed.sendAnswer },
  }
  return feed
}

async function startWidget ({ cableLive, onSent } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cma-realtime-'))
  const prefs = createPrefs({ file: path.join(dir, 'prefs.json'), platform: 'darwin' })
  const store = { get: () => state, onChange: () => () => {} }
  const feed = widgetFeed()
  const electron = widgetElectron()
  const ipc = widgetIpc()
  const widget = W.createWidgetController({ store, prefs, feed, getMainWindow: () => null, openBot () {}, electron, platform: 'darwin', env: {}, ...(cableLive ? { cableLive } : {}), ...(onSent ? { onSent } : {}) })
  widget.registerIpc(ipc)
  widget.sync()
  await tick()
  const win = electron.windows.at(-1)
  ipc.emit('cma-widget:hit-rects', win, { rects: [], dockHeight: 300 })
  const shown = () => win.sent.filter(([c]) => c === 'cma-widget:conversation').map(([, p]) => p)
  const answer = async (conversation, at = 0) => { feed.waiting.splice(at, 1)[0](conversation); await tick() }
  // The feed has no threads route here, so a seat click opens the chat.
  const open = async (botId, conversation) => {
    ipc.emit('cma-widget:recents', win, { bot_id: botId, seat_y: 120 })
    await tick()
    if (conversation !== undefined) await answer(conversation)
  }
  return { widget, ipc, win, feed, shown, answer, open }
}

test('dock: a ping refetches the open chat once for a burst; a closed dock fetches nothing', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] })
  const { widget, feed, shown, answer, open } = await startWidget()
  assert.equal(widget.refreshConversation({}), false, 'nothing open')
  t.mock.timers.tick(1000)
  assert.equal(feed.asked.length, 0)

  await open(ADA, convo(ADA, [msg('u1', 'user', 'Hi')]))
  assert.equal(feed.asked.length, 1)
  for (let i = 0; i < 5; i++) assert.equal(widget.refreshConversation({ reason: 'chat' }), true)
  assert.equal(feed.asked.length, 1, 'not before the burst settles')
  t.mock.timers.tick(W.CONVERSATION_REFRESH_MS)
  assert.equal(feed.asked.length, 2, 'five pings, one fetch')
  await answer(convo(ADA, [msg('u1', 'user', 'Hi'), msg('a1', 'assistant', 'Hello')]))
  assert.deepEqual(shown().at(-1).messages.map((m) => m.id), ['u1', 'a1'])
  assert.ok(W.CONVERSATION_REFRESH_MS <= 300, 'well inside a second')
  widget.destroy()
})

test('dock: one fetch at a time — a ping during a fetch queues exactly one more; out-of-order answers are dropped', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] })
  const { widget, feed, shown, answer, open } = await startWidget()
  await open(ADA, convo(ADA, [msg('u1', 'user', 'Hi')]))
  widget.refreshConversation()
  t.mock.timers.tick(W.CONVERSATION_REFRESH_MS)
  assert.equal(feed.asked.length, 2)
  // Three more pings while that one is out.
  for (let i = 0; i < 3; i++) { widget.refreshConversation(); t.mock.timers.tick(W.CONVERSATION_REFRESH_MS) }
  assert.equal(feed.asked.length, 2, 'never a second fetch beside it')
  await answer(convo(ADA, [msg('u1', 'user', 'Hi'), msg('a1', 'assistant', 'Hel')]))
  t.mock.timers.tick(W.CONVERSATION_REFRESH_MS)
  assert.equal(feed.asked.length, 3, 'one more, for what the first may have missed')
  await answer(convo(ADA, [msg('u1', 'user', 'Hi'), msg('a1', 'assistant', 'Hello')]))
  t.mock.timers.tick(1000)
  assert.equal(feed.asked.length, 3, 'and no more')
  assert.equal(shown().at(-1).messages.at(-1).body, 'Hello')

  // Two fetches out at once (the store changed mid-fetch): the older answer,
  // arriving last, is dropped.
  widget.refreshConversation()
  t.mock.timers.tick(W.CONVERSATION_REFRESH_MS)
  widget.sync()
  assert.equal(feed.waiting.length, 2)
  const before = shown().length
  await answer(convo(ADA, [msg('u1', 'user', 'Hi'), msg('a1', 'assistant', 'Hello'), msg('u2', 'user', 'Newest')]), 1)
  await answer(convo(ADA, [msg('u1', 'user', 'Hi')]), 0)
  assert.equal(shown().length, before + 1)
  assert.equal(shown().at(-1).messages.at(-1).body, 'Newest', 'the stale answer never reaches the page')
  widget.destroy()
})

test('dock: a ping that names a conversation refetches only when it is the open one, or the open one is not known yet', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] })
  const { widget, feed, open } = await startWidget()
  await open(ADA)
  assert.equal(widget.refreshConversation({ chatId: OTHER_THREAD, botId: MANAGER }), false, 'not known yet, but another seat')
  assert.equal(widget.refreshConversation({ chatId: OTHER_THREAD }), true, 'the open chat\'s id is not known yet: refetch')
  feed.waiting.shift()(convo(ADA, [msg('u1', 'user', 'Hi')]))
  await tick()
  t.mock.timers.tick(W.CONVERSATION_REFRESH_MS)
  feed.waiting.shift()(convo(ADA, [msg('u1', 'user', 'Hi')]))
  await tick()
  const asked = feed.asked.length

  assert.equal(widget.refreshConversation({ chatId: OTHER_THREAD }), false, 'another chat')
  assert.equal(widget.refreshConversation({ chatId: OTHER_THREAD, botId: MANAGER }), false, 'another bot\'s chat')
  assert.equal(widget.refreshConversation({ botId: MANAGER }), false, 'another bot')
  t.mock.timers.tick(1000)
  assert.equal(feed.asked.length, asked)
  assert.equal(widget.refreshConversation({ chatId: THREAD }), true, 'the open chat')
  assert.equal(widget.refreshConversation({ chatId: OTHER_THREAD, botId: ADA }), false, 'another conversation of the open bot: the id decides')
  assert.equal(widget.refreshConversation({ chatId: THREAD, botId: ADA }), true)
  assert.equal(widget.refreshConversation({ botId: ADA }), true)
  assert.equal(widget.refreshConversation({ chatId: 'not an id!' }), true, 'an id that is no id names nothing')
  t.mock.timers.tick(W.CONVERSATION_REFRESH_MS)
  assert.equal(feed.asked.length, asked + 1)
  widget.destroy()
})

test('dock: the poll runs every 2.5s only while the cable is down; every 5s while it is up', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] })
  assert.deepEqual([W.CONVERSATION_FALLBACK_POLL_MS, W.CONVERSATION_POLL_MS], [2500, 5000])
  let live = false
  const { widget, feed, open } = await startWidget({ cableLive: () => live })
  await open(ADA, convo(ADA, []))
  const polls = async (ms) => {
    const before = feed.asked.length
    for (let at = 0; at < ms; at += 500) {
      t.mock.timers.tick(500)
      while (feed.waiting.length) feed.waiting.shift()(convo(ADA, []))
      await tick()
    }
    return feed.asked.length - before
  }
  assert.equal(await polls(10_000), 4, 'cable down: every 2.5s')
  live = true
  assert.equal(await polls(20_000), 4, 'cable up: every 5s')
  live = false
  assert.equal(await polls(10_000), 4, 'down again: back to 2.5s')
  widget.destroy()
})

test('dock: a send tells the island once the server has it; a fetch that overlaps the send is dropped, so the sent row is never taken back', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] })
  const sentTo = []
  const { widget, ipc, win, feed, shown, answer, open } = await startWidget({ onSent: (s) => sentTo.push(s) })
  await open(ADA, convo(ADA, [msg('u1', 'user', 'Hi')]))

  // A ping's fetch goes out, then the user sends; the fetch answers last,
  // from before the message.
  widget.refreshConversation()
  t.mock.timers.tick(W.CONVERSATION_REFRESH_MS)
  assert.equal(feed.waiting.length, 1)
  feed.sendAnswer = convo(ADA, [msg('u1', 'user', 'Hi'), msg('u2', 'user', 'One more thing')])
  const view = await ipc.emit('cma-widget:send', win, { bot_id: ADA, body: 'One more thing' })
  assert.deepEqual(view.messages.map((m) => m.id), ['u1', 'u2'], 'the page gets the server\'s row for what it sent, once')
  assert.deepEqual(sentTo, [{ bot_id: ADA }])
  const before = shown().length
  await answer(convo(ADA, [msg('u1', 'user', 'Hi')]))
  assert.equal(shown().length, before, 'the older answer is dropped')

  // A send the server did not take tells nobody.
  feed.sendAnswer = null
  assert.equal(await ipc.emit('cma-widget:send', win, { bot_id: ADA, body: 'Lost' }), null)
  assert.equal(sentTo.length, 1)
  widget.destroy()
})

// --- The island's Manager thread ----------------------------------------------

async function startIsland ({ onSent, openStream, state: shown = state } = {}) {
  const store = { get: () => shown, onChange: () => () => {} }
  const feed = {
    asked: 0,
    waiting: [],
    streams: [],
    sendAnswer: null,
    isSignedIn: () => true,
    conversation () { feed.asked++; return new Promise((resolve) => feed.waiting.push(resolve)) },
    sendMessage: async () => (typeof feed.sendAnswer === 'function' ? feed.sendAnswer() : feed.sendAnswer),
    openStream: (input) => { feed.streams.push(input); return openStream ? openStream(input) : { close () {} } },
  }
  const electron = island.fakeElectron()
  const controller = I.createIslandController({ store, prefs: createPrefs({ platform: 'darwin' }), feed, getMainWindow: () => null, openBot () {}, platform: 'darwin', electron, ...(onSent ? { onSent } : {}) })
  const ipc = island.fakeIpc()
  controller.registerIpc(ipc)
  controller.sync()
  await tick()
  const win = electron.windows.at(-1)
  ipc.emit('cma-island:ready', win)
  const composers = () => win.sent.filter(([c]) => c === 'cma-island:composer').map(([, p]) => p)
  const answer = async (conversation, at = 0) => { feed.waiting.splice(at, 1)[0](conversation); await tick() }
  const open = async (conversation) => {
    ipc.emit('cma-island:compose', win)
    await tick()
    if (conversation !== undefined) await answer(conversation)
  }
  return { controller, ipc, win, feed, composers, last: () => composers().at(-1), answer, open, send: (text) => ipc.emit('cma-island:send', win, text) }
}

const bodies = (view) => view.history.map((m) => m.body)

test('island: a ping refetches the open composer\'s Manager thread once for a burst; a closed island fetches nothing', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] })
  const { controller, feed, last, answer, open } = await startIsland()
  assert.equal(controller.refreshComposer({}), false, 'closed')
  t.mock.timers.tick(1000)
  assert.equal(feed.asked, 0)

  await open(convo('manager', [msg('u1', 'user', 'Hi'), msg('a1', 'assistant', 'Hello')]))
  assert.equal(feed.asked, 1)
  for (let i = 0; i < 5; i++) assert.equal(controller.refreshComposer({ reason: 'chat' }), true)
  assert.equal(feed.asked, 1)
  t.mock.timers.tick(I.MANAGER_REFRESH_MS)
  assert.equal(feed.asked, 2, 'five pings, one fetch')
  // Three more while it is out: exactly one more after it.
  for (let i = 0; i < 3; i++) { controller.refreshComposer(); t.mock.timers.tick(I.MANAGER_REFRESH_MS) }
  assert.equal(feed.asked, 2)
  await answer(convo('manager', [msg('u1', 'user', 'Hi'), msg('a1', 'assistant', 'Hello'), msg('u2', 'user', 'From the app'), msg('a2', 'assistant', 'Seen')]))
  assert.deepEqual(bodies(last()), ['Hi', 'Hello', 'From the app', 'Seen'])
  t.mock.timers.tick(I.MANAGER_REFRESH_MS)
  assert.equal(feed.asked, 3)
  await answer(convo('manager', [msg('u1', 'user', 'Hi'), msg('a1', 'assistant', 'Hello'), msg('u2', 'user', 'From the app'), msg('a2', 'assistant', 'Seen')]))
  t.mock.timers.tick(1000)
  assert.equal(feed.asked, 3)
  assert.equal(new Set(last().history.map((m) => m.id)).size, 4, 'no row twice')
  assert.ok(I.MANAGER_REFRESH_MS <= 300)
  controller.destroy()
})

test('island: a ping that names another conversation is not for the island — another member\'s Manager thread included; its own is, and so is a bare one', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] })
  const { controller, feed, open } = await startIsland()
  await open(convo('manager', [msg('u1', 'user', 'Hi'), msg('a1', 'assistant', 'Hello')]))
  assert.equal(controller.refreshComposer({ chatId: OTHER_THREAD }), false)
  assert.equal(controller.refreshComposer({ chatId: OTHER_THREAD, botId: ADA }), false)
  assert.equal(controller.refreshComposer({ botId: ADA }), false, 'a message to another bot (the dock\'s send)')
  t.mock.timers.tick(1000)
  assert.equal(feed.asked, 1)
  assert.equal(controller.refreshComposer({ chatId: THREAD }), true)
  assert.equal(controller.refreshComposer({ chatId: OTHER_THREAD, botId: 'manager' }), false, 'seat "manager", another conversation: another member\'s thread')
  assert.equal(controller.refreshComposer({ botId: 'manager' }), true)
  assert.equal(controller.refreshComposer({ reason: null, chatId: null, botId: null }), true, 'the old ping')
  // The ping as the cable hands it over, for seat "manager".
  const fromCable = (attrs) => ({ reason: 'threads', ...C.classify(frame(ping(attrs)), STREAM).chat })
  assert.equal(controller.refreshComposer(fromCable(named({ seat: 'manager', conversation: THREAD }))), true, 'the open Manager thread')
  assert.equal(controller.refreshComposer(fromCable(named({ seat: 'manager', conversation: OTHER_THREAD }))), false, 'seat "manager", not this conversation')
  assert.equal(controller.refreshComposer(fromCable('data-reason="threads"')), true, 'the bare ping of a private conversation')
  assert.equal(controller.refreshComposer(fromCable(named({ seat: ADA, conversation: OTHER_THREAD }))), false, 'a bot\'s session')
  t.mock.timers.tick(I.MANAGER_REFRESH_MS)
  assert.equal(feed.asked, 2)
  controller.destroy()
})

test('island: an answer older than a newer fetch is dropped', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] })
  const { controller, ipc, win, feed, last, answer, open } = await startIsland()
  await open(convo('manager', [msg('u1', 'user', 'Hi'), msg('a1', 'assistant', 'Hello')]))
  controller.refreshComposer()
  t.mock.timers.tick(I.MANAGER_REFRESH_MS)
  // The composer is opened again while that is out: a newer fetch.
  ipc.emit('cma-island:compose', win)
  await tick()
  assert.equal(feed.waiting.length, 2)
  await answer(convo('manager', [msg('u1', 'user', 'Hi'), msg('a1', 'assistant', 'Hello'), msg('u2', 'user', 'Newer'), msg('a2', 'assistant', 'Yes')]), 1)
  await answer(convo('manager', [msg('u1', 'user', 'Hi')]), 0)
  assert.deepEqual(bodies(last()), ['Hi', 'Hello', 'Newer', 'Yes'], 'the stale answer changes nothing')
  controller.destroy()
})

test('island: its own send is never fought — a refresh mid-send or mid-stream fetches nothing, a stale fetch is dropped, the sent row shows once, and the dock is told', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] })
  const sentTo = []
  const { controller, feed, last, composers, answer, open, send } = await startIsland({ onSent: (s) => sentTo.push(s) })
  await open(convo('manager', [msg('u1', 'user', 'Hi'), msg('a1', 'assistant', 'Hello')]))

  // A ping's fetch is out when the user sends.
  controller.refreshComposer()
  t.mock.timers.tick(I.MANAGER_REFRESH_MS)
  assert.equal(feed.waiting.length, 1)
  let taken
  feed.sendAnswer = () => new Promise((resolve) => { taken = resolve })
  const sending = send('Plan my week')
  await tick()
  // Mid-send: a ping fetches nothing, and the fetch from before the send is dropped.
  controller.refreshComposer()
  t.mock.timers.tick(I.MANAGER_REFRESH_MS)
  assert.equal(feed.asked, 2, 'no fetch while the send is out')
  const before = composers().length
  await answer(convo('manager', [msg('u1', 'user', 'Hi'), msg('a1', 'assistant', 'Hello')]))
  assert.equal(composers().length, before, 'an answer from before the send is not shown')
  taken(convo('manager', [msg('u1', 'user', 'Hi'), msg('a1', 'assistant', 'Hello'), msg('u2', 'user', 'Plan my week')]))
  assert.equal(await sending, true)
  assert.deepEqual(sentTo, [{ bot_id: 'manager' }])
  assert.deepEqual([bodies(last()), last().sent.body, last().awaiting], [['Hi', 'Hello'], 'Plan my week', true], 'the sent row once: not in the history as well')

  // The reply is streaming: pings (the server's own, for this very message) fetch nothing.
  assert.equal(feed.streams.length, 1)
  controller.refreshComposer({ reason: 'chat', chatId: THREAD })
  t.mock.timers.tick(I.MANAGER_REFRESH_MS)
  assert.equal(feed.asked, 2)
  assert.deepEqual([last().sent.body, last().awaiting], ['Plan my week', true])
  controller.destroy()
})

test('island: while its reply is polled for (no stream), a ping hurries that poll along rather than starting a fetch of its own', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] })
  const { controller, feed, last, answer, open, send } = await startIsland({ openStream: (input) => { queueMicrotask(() => { input.onStatus(503); input.onEnd() }); return { close () {} } } })
  await open(convo('manager', []))
  feed.sendAnswer = convo('manager', [msg('u1', 'user', 'Plan my week')])
  assert.equal(await send('Plan my week'), true)
  await tick()
  assert.equal(last().awaiting, true)
  const asked = feed.asked
  controller.refreshComposer({ reason: 'chat' })
  t.mock.timers.tick(I.MANAGER_REFRESH_MS)
  assert.equal(feed.asked, asked + 1, 'the reply poll, now')
  controller.refreshComposer({ reason: 'chat' })
  t.mock.timers.tick(I.MANAGER_REFRESH_MS)
  assert.equal(feed.asked, asked + 1, 'and not a second beside it')
  await answer(convo('manager', [msg('u1', 'user', 'Plan my week'), msg('a1', 'assistant', 'Done.')]))
  assert.deepEqual([last().awaiting, last().reply.body, bodies(last())], [false, 'Done.', []], 'the reply lands once, under the sent row')
  controller.destroy()
})

test('island: a message sent from the dock or the app shows within the refresh, and its reply is followed as the island\'s own', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] })
  const { controller, feed, last, answer, open } = await startIsland()
  await open(convo('manager', [msg('u1', 'user', 'Hi'), msg('a1', 'assistant', 'Hello')]))
  assert.deepEqual([last().sent, last().awaiting], [null, false], 'an old thread is not "awaiting" just for being open')

  controller.refreshComposer({ botId: 'manager' })
  t.mock.timers.tick(I.MANAGER_REFRESH_MS)
  await answer(convo('manager', [msg('u1', 'user', 'Hi'), msg('a1', 'assistant', 'Hello'), msg('u2', 'user', 'From the dock')]))
  assert.deepEqual([bodies(last()), last().sent.body, last().awaiting], [['Hi', 'Hello'], 'From the dock', true], 'once: as the sent row, not in the history too')
  assert.equal(feed.streams.length, 1)
  assert.equal(feed.streams[0].path, `/desktop/widget/bots/manager/stream?conversation_id=${THREAD}`)

  const stream = feed.streams[0]
  stream.onStatus(200)
  stream.onChunk(`event: delta\ndata: ${JSON.stringify({ message_id: '9', text: 'On it.', offset: 6 })}\n\n`)
  assert.deepEqual(last().reply, { id: '9', body: 'On it.', streaming: true }, 'the reply streams in here too')
  controller.destroy()
})

test('island: the session going on elsewhere after the island\'s own exchange shows whole, each row once', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] })
  const { controller, feed, last, answer, open, send } = await startIsland()
  await open(convo('manager', []))
  feed.sendAnswer = convo('manager', [msg('u1', 'user', 'Plan my week'), msg('a1', 'assistant', 'Done.')])
  assert.equal(await send('Plan my week'), true)
  assert.deepEqual([last().sent.body, last().reply.body, last().awaiting], ['Plan my week', 'Done.', false])

  controller.refreshComposer()
  t.mock.timers.tick(I.MANAGER_REFRESH_MS)
  await answer(convo('manager', [msg('u1', 'user', 'Plan my week'), msg('a1', 'assistant', 'Done.'), msg('u2', 'user', 'And Friday?'), msg('a2', 'assistant', 'Friday too.')]))
  assert.deepEqual([bodies(last()), last().sent, last().reply], [['Plan my week', 'Done.', 'And Friday?', 'Friday too.'], null, null])
  assert.equal(new Set(last().history.map((m) => m.id)).size, 4)
  controller.destroy()
})

test('island: a refresh never undoes a dismissal — the "New message" opened stays cleared after pings refetch the thread', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] })
  const news = widgetStateFrom({ ...fixture, manager: { ...fixture.manager, mood: 'responded', needs_count: 1, state: { ...(fixture.manager.state || {}), waiting: false, message_id: 'm1' } } })
  const { controller, ipc, win, feed, answer, open } = await startIsland({ state: news })
  const view = () => win.sent.filter(([c]) => c === 'cma-island:view').map(([, p]) => p).at(-1)
  assert.equal(view().mode, 'message', 'the Manager\'s new message')
  const thread = convo('manager', [msg('u1', 'user', 'Hi'), msg('a1', 'assistant', 'Hello')])
  await open(thread)
  ipc.emit('cma-island:collapse', win)
  await tick()
  const cleared = view()
  assert.notEqual(cleared.mode, 'message', 'opened: cleared')

  await open(thread)
  for (const p of [{}, { reason: 'threads', chatId: THREAD, botId: 'manager', role: 'assistant' }]) {
    controller.refreshComposer(p)
    t.mock.timers.tick(I.MANAGER_REFRESH_MS)
    await answer(thread)
  }
  assert.equal(feed.asked, 4)
  ipc.emit('cma-island:collapse', win)
  await tick()
  assert.deepEqual(view(), cleared, 'still cleared: the indicator does not come back')
  controller.destroy()
})

test('the pure parts: what moved on, and what was sent elsewhere', () => {
  const sent = { id: 'u1', body: 'Hi' }
  assert.equal(composer.movedOn(sent, convo('manager', [msg('u1', 'user', 'Hi'), msg('a1', 'assistant', 'Hello')])), false)
  assert.equal(composer.movedOn(sent, convo('manager', [msg('u1', 'user', 'Hi'), msg('a1', 'assistant', 'Hello'), msg('u2', 'user', 'More')])), true)
  assert.equal(composer.movedOn(sent, convo('manager', [msg('u9', 'user', 'Other')])), false, 'not there at all')
  assert.equal(composer.movedOn(null, convo('manager', [msg('u1', 'user', 'Hi')])), false)

  const previous = convo('manager', [msg('u1', 'user', 'Hi'), msg('a1', 'assistant', 'Hello')])
  assert.deepEqual(composer.sentElsewhere(previous, convo('manager', [...previous.messages, msg('u2', 'user', ' New ')])), { id: 'u2', body: 'New' })
  assert.equal(composer.sentElsewhere(previous, convo('manager', [...previous.messages, msg('u2', 'user', 'New'), msg('a2', 'assistant', 'Reply')])), null, 'already answered')
  assert.equal(composer.sentElsewhere(previous, previous), null)
  assert.equal(composer.sentElsewhere(convo('manager', [msg('u1', 'user', 'Hi')]), convo('manager', [msg('u1', 'user', 'Hi')])), null, 'one the island already had')
  assert.equal(composer.sentElsewhere(null, convo('manager', [msg('u2', 'user', 'New')])), null, 'nothing to compare with: the first load')
})

// --- Main: the wiring ----------------------------------------------------------

test('main: every cable ping and each surface\'s send refresh the other open chats; the main window is never reloaded for it', () => {
  const main = fs.readFileSync(path.join(__dirname, '..', 'src', 'main.js'), 'utf8')
  assert.match(main, /onChat: \(ping\) => refreshOpenChats\(ping\)/)
  const fn = main.slice(main.indexOf('function refreshOpenChats'), main.indexOf('function startWidgetFeedAndTray'))
  assert.match(fn, /widget\?\.refreshConversation\?\.\(ping\)/)
  assert.match(fn, /island\?\.refreshComposer\?\.\(ping\)/)
  assert.doesNotMatch(fn, /mainWindow|reload|loadURL/, 'the web app keeps its own page up to date')
  assert.match(main, /onSent: \(sentTo\) => refreshOpenChats\(\{ botId: sentTo\?\.bot_id \}, \{ except: 'widget' \}\)/)
  assert.match(main, /onSent: \(sentTo\) => refreshOpenChats\(\{ botId: sentTo\?\.bot_id \}, \{ except: 'island' \}\)/)
  assert.match(main, /cableLive: \(\) => cable\?\.state\(\) === 'live'/)
})
