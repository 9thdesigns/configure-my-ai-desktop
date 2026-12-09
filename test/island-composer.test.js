// The island's Manager composer, pure parts (src/island-composer.js) and
// the controller end to end against a fake Electron: the shortcut list and
// its tray submenu, the lines shown, how a reply is recognised, and the
// flow — a click (or the global shortcut) opens it focused, Enter sends to
// the Manager over the widget route, the reply is polled for and lands in
// place (or as "New message" once closed), closing gives the keyboard back
// and trims the window only after the page has closed the shell.

const test = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const fixture = require('./fixtures/widget.json')
const { widgetStateFrom } = require('../src/widget-state')
const { createPrefs } = require('../src/prefs')
const { trayMenuTemplate } = require('../src/tray')
const C = require('../src/island-composer')
const I = require('../src/island-window')

const msg = (id, role, body) => ({ id, role, body, created_at: null })
const CONVO = { bot_id: 'manager', messages: [msg('1', 'assistant', 'Morning. Three things today.'), msg('2', 'user', 'Go on'), msg('3', 'assistant', 'First, the launch plan\nis ready.'), msg('4', 'assistant', 'Second, Ada needs a review.')], pending: null }

test('the shortcut is one of a fixed list, labelled in each platform\'s words', () => {
  assert.deepEqual(C.SHORTCUTS.map((s) => s.id), ['ctrl-alt-space', 'ctrl-alt-m', 'cmd-shift-space', 'off'])
  assert.equal(C.DEFAULT_SHORTCUT, 'ctrl-alt-space')
  assert.equal(C.shortcutFor('ctrl-alt-space').accelerator, 'Control+Alt+Space')
  assert.equal(C.shortcutFor('off').accelerator, null)
  assert.equal(C.shortcutFor('Command+Q').id, 'ctrl-alt-space', 'unknown: the default, never the string')
  assert.equal(C.shortcutLabel('ctrl-alt-space', 'darwin'), '⌃⌥Space')
  assert.equal(C.shortcutLabel('ctrl-alt-space', 'win32'), 'Ctrl+Alt+Space')
  const picked = []
  const items = C.shortcutMenuItems('ctrl-alt-m', { platform: 'darwin' }, (id) => picked.push(id))
  assert.deepEqual(items.map((i) => [i.type, i.checked]), [['radio', false], ['radio', true], ['radio', false], ['radio', false]])
  items[3].click()
  assert.deepEqual(picked, ['off'])
  assert.match(C.shortcutMenuItems('ctrl-alt-space', { platform: 'darwin', unavailable: true })[0].label, /in use by another app/)
})

test('the tray has an Island Shortcut submenu, greyed out while the island is hidden', () => {
  const calls = []
  const template = trayMenuTemplate(null, { prefs: { showIsland: true, islandShortcut: 'ctrl-alt-space' }, platform: 'darwin' }, { setIslandShortcut: (id) => calls.push(id) })
  const item = template.find((i) => i.id === 'island-shortcut')
  assert.equal(item.enabled, true)
  item.submenu.find((i) => i.id === 'island-shortcut-cmd-shift-space').click()
  assert.deepEqual(calls, ['cmd-shift-space'])
  assert.equal(trayMenuTemplate(null, { prefs: { showIsland: false }, platform: 'darwin' }, {}).find((i) => i.id === 'island-shortcut').enabled, false)
})

test('the open island shows the session: both sides, whole, line breaks kept', () => {
  assert.deepEqual(C.sessionMessages(CONVO), [
    { id: '1', role: 'assistant', body: 'Morning. Three things today.' },
    { id: '2', role: 'user', body: 'Go on' },
    { id: '3', role: 'assistant', body: 'First, the launch plan\nis ready.' },
    { id: '4', role: 'assistant', body: 'Second, Ada needs a review.' },
  ])
  assert.deepEqual(C.sessionMessages(null), [])
  // A long message is not cut at a line or two: whole up to MAX_REPLY.
  assert.equal(C.sessionMessages({ messages: [msg('9', 'assistant', 'x'.repeat(5000))] })[0].body.length, 5000)
  assert.equal(C.sessionMessages({ messages: [msg('9', 'assistant', 'x'.repeat(C.MAX_REPLY + 50))] })[0].body.length, C.MAX_REPLY)
  // The newest HISTORY of a long session.
  const long = { messages: Array.from({ length: C.HISTORY + 5 }, (_, i) => msg(String(i), i % 2 ? 'user' : 'assistant', `m${i}`)) }
  const shown = C.sessionMessages(long)
  assert.equal(shown.length, C.HISTORY)
  assert.equal(shown.at(-1).id, String(C.HISTORY + 4))
  // System rows are not chat.
  assert.deepEqual(C.sessionMessages({ messages: [msg('s', 'system', 'tool ran')] }), [])
})

test('while something is sent, the history stops before it (the sent text and reply are drawn on their own)', () => {
  const sentConvo = { messages: [...CONVO.messages, msg('5', 'user', 'Show me the plan'), msg('6', 'assistant', 'Here it is.')] }
  const sent = C.sentIn(sentConvo, 'Show me the plan')
  assert.deepEqual(C.sessionMessages(sentConvo, sent).map((m) => m.id), ['1', '2', '3', '4'])
  // Not on the server yet: everything is history.
  assert.equal(C.sessionMessages(CONVO, { id: null, body: 'Not there' }).length, 4)
})

test('the reply is the first Manager message after what was sent', () => {
  const sentConvo = { messages: [...CONVO.messages, msg('5', 'user', 'Show me the plan')] }
  const sent = C.sentIn(sentConvo, ' Show me  the plan ')
  assert.deepEqual(sent, { id: '5', body: 'Show me the plan' })
  assert.equal(C.replyTo(sent, sentConvo), null, 'not yet')
  const replied = { messages: [...sentConvo.messages, msg('6', 'assistant', 'Here it is: …')] }
  assert.deepEqual(C.replyTo(sent, replied), { id: '6', body: 'Here it is: …' })
  // The sent message's id unknown: matched by its text.
  assert.deepEqual(C.replyTo({ id: null, body: 'Show me the plan' }, replied), { id: '6', body: 'Here it is: …' })
  assert.equal(C.replyTo(null, replied), null)
})

test('the composer view: the session before sending; the sent text, then the reply or the dots', () => {
  const before = C.composerView({ manager: null, conversation: CONVO })
  assert.equal(before.manager.name, 'Manager')
  assert.equal(before.history.length, 4)
  assert.equal(before.sent, null)
  assert.equal(before.fresh, false)
  const waiting = C.composerView({ conversation: CONVO, sent: { id: 'x', body: 'Hi' }, awaiting: true })
  assert.deepEqual([waiting.sent, waiting.awaiting, waiting.reply], [{ body: 'Hi' }, true, null])
  // What was sent keeps its line breaks.
  assert.equal(C.composerView({ conversation: CONVO, sent: { id: 'x', body: 'one\ntwo' } }).sent.body, 'one\ntwo')
  // After Reset: nothing shown until the next send.
  const fresh = C.composerView({ conversation: CONVO, fresh: true })
  assert.deepEqual([fresh.history, fresh.fresh], [[], true])
  assert.equal(C.composerView({ conversation: CONVO, error: 'evil' }).error, null)
  assert.equal(C.composerView({ conversation: CONVO, error: 'timeout' }).error, 'timeout')
})

// --- The controller -------------------------------------------------------------

const display = { id: 1, bounds: { x: 0, y: 0, width: 1512, height: 982 }, workArea: { x: 0, y: 37, width: 1512, height: 945 } }

function fakeElectron ({ taken = [] } = {}) {
  const windows = []
  class BrowserWindow extends EventEmitter {
    constructor (options) {
      super()
      this.visible = false
      this.bounds = { x: 0, y: 0, width: options.width, height: options.height }
      this.sent = []
      this.focusable = false
      this.focused = false
      this.blurs = 0
      this.webContents = Object.assign(new EventEmitter(), {
        send: (channel, payload) => this.sent.push([channel, payload]),
        setWindowOpenHandler () {},
        getURL: () => I.HTML_URL,
      })
      windows.push(this)
    }

    setAlwaysOnTop () {}
    setVisibleOnAllWorkspaces () {}
    loadFile () { setImmediate(() => this.emit('ready-to-show')) }
    isDestroyed () { return false }
    isVisible () { return this.visible }
    showInactive () { this.visible = true }
    hide () { this.visible = false }
    setBounds (b) { this.bounds = b }
    getBounds () { return { ...this.bounds } }
    setIgnoreMouseEvents () {}
    setFocusable (on) { this.focusable = on }
    focus () { this.focused = true }
    blur () { this.focused = false; this.blurs++ }
    destroy () { this.emit('closed') }
  }
  const screen = Object.assign(new EventEmitter(), {
    getAllDisplays: () => [display],
    getPrimaryDisplay: () => display,
    getCursorScreenPoint: () => ({ x: -1, y: -1 }),
  })
  const shortcuts = new Map()
  const globalShortcut = {
    register (acc, fn) { if (taken.includes(acc)) return false; shortcuts.set(acc, fn); return true },
    unregister (acc) { shortcuts.delete(acc) },
  }
  const session = { fromPartition: () => ({ setPermissionRequestHandler () {}, setPermissionCheckHandler () {} }) }
  return { BrowserWindow, screen, session, globalShortcut, shortcuts, windows }
}

function fakeIpc () {
  const handlers = {}
  return {
    on: (ch, fn) => { handlers[ch] = fn },
    handle: (ch, fn) => { handlers[ch] = fn },
    emit (ch, win, payload, { url = I.HTML_URL } = {}) { return handlers[ch]({ sender: win.webContents, senderFrame: { url } }, payload) },
  }
}

// The Manager, as the server would answer: a send appends the user's message;
// replyAfter polls later, the Manager's reply is there.
function fakeFeed ({ replyAfter = 2, failSend = false } = {}) {
  let messages = [...CONVO.messages]
  let polls = 0
  let pending = null
  const feed = {
    sends: [],
    sendOptions: [],
    limits: [],
    isSignedIn: () => true,
    async conversation (id, _conversationId = null, { limit } = {}) {
      assert.equal(id, 'manager')
      feed.limits.push(limit)
      if (pending && ++polls >= replyAfter) {
        messages = [...messages, msg(`r${messages.length}`, 'assistant', `Reply to: ${pending}`)]
        pending = null
      }
      return { bot_id: 'manager', messages, pending: null }
    },
    async sendMessage (input, options) {
      feed.sends.push(input)
      feed.sendOptions.push(options)
      if (failSend) return null
      messages = [...messages, msg(`u${messages.length}`, 'user', input.body)]
      pending = input.body
      polls = 0
      return { bot_id: 'manager', messages, pending: null }
    },
  }
  return feed
}

const flush = async () => { for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve)) }

async function start (t, { feed = fakeFeed(), electron = fakeElectron(), prefs = createPrefs({ platform: 'darwin' }), state = widgetStateFrom(fixture), platform = 'darwin' } = {}) {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] })
  const store = { get: () => state, onChange: () => () => {} }
  const island = I.createIslandController({ store, prefs, feed, getMainWindow: () => null, openBot () {}, platform, electron })
  const ipc = fakeIpc()
  island.registerIpc(ipc)
  island.sync()
  await flush()
  const win = electron.windows.at(-1)
  ipc.emit('cma-island:ready', win)
  const last = (ch) => win.sent.filter(([c]) => c === ch).at(-1)?.[1]
  return { island, ipc, win, feed, electron, prefs, layout: () => last('cma-island:layout'), composer: () => last('cma-island:composer') }
}

test('a click opens the composer, focused, with the session so far', async (t) => {
  const { ipc, win, layout, composer, feed } = await start(t)
  ipc.emit('cma-island:compose', win)
  await flush()
  assert.deepEqual([layout().expanded, layout().composing, layout().focused], [true, true, true])
  assert.equal(win.focusable, true)
  assert.equal(win.focused, true)
  assert.deepEqual(composer().history.map((l) => l.id), ['1', '2', '3', '4'])
  assert.equal(composer().manager.id, 'manager')
  assert.equal(feed.limits.at(-1), C.HISTORY, 'fetches the newest HISTORY messages, not the dock\'s 20')
})

test('Reset: the island empties, and the next send starts a new thread', async (t) => {
  const { ipc, win, feed, composer } = await start(t)
  ipc.emit('cma-island:compose', win)
  await flush()
  ipc.emit('cma-island:reset', win)
  await flush()
  assert.deepEqual([composer().history, composer().fresh, composer().sent], [[], true, null])
  // Closing and opening again keeps it empty: nothing to load until a send.
  ipc.emit('cma-island:compose', win)
  await flush()
  assert.deepEqual(composer().history, [])
  assert.equal(await ipc.emit('cma-island:send', win, 'Start over'), true)
  assert.deepEqual(feed.sends.at(-1), { bot_id: 'manager', body: 'Start over' })
  assert.equal(feed.sendOptions.at(-1).newThread, true)
  assert.match(feed.sendOptions.at(-1).requestId, /^[0-9a-f-]{36}$/, 'with a request id')
  assert.equal(composer().fresh, false)
})

test('Enter sends to the Manager over the widget route; the reply is polled for and lands in place', async (t) => {
  const { ipc, win, feed, composer } = await start(t, { feed: fakeFeed({ replyAfter: 2 }) })
  ipc.emit('cma-island:compose', win)
  await flush()
  assert.equal(await ipc.emit('cma-island:send', win, 'Show me the plan'), true)
  assert.deepEqual(feed.sends, [{ bot_id: 'manager', body: 'Show me the plan' }])
  assert.deepEqual([composer().sent.body, composer().awaiting, composer().reply], ['Show me the plan', true, null])
  assert.equal(await ipc.emit('cma-island:send', win, 'again'), false, 'one at a time')
  t.mock.timers.tick(C.REPLY_POLL_MS)
  await flush()
  assert.equal(composer().awaiting, true)
  t.mock.timers.tick(C.REPLY_POLL_MS)
  await flush()
  assert.equal(composer().awaiting, false)
  assert.equal(composer().reply.body, 'Reply to: Show me the plan')
})

test('Enter: the sent line and the dots go out at once, before the POST answers; a second send waits', async (t) => {
  const feed = fakeFeed({ replyAfter: 1 })
  const real = feed.sendMessage
  let release = null
  feed.sendMessage = (input, options) => new Promise((resolve) => { release = () => resolve(real(input, options)) })
  const { ipc, win, composer } = await start(t, { feed })
  ipc.emit('cma-island:compose', win)
  await flush()
  // Same words as an earlier message with an answer under it: never that answer.
  const sending = ipc.emit('cma-island:send', win, 'Go on')
  assert.deepEqual([composer().sent, composer().awaiting, composer().reply, composer().pending, composer().error], [{ body: 'Go on' }, true, null, true, null])
  assert.deepEqual(composer().history.map((l) => l.id), ['1', '2', '3', '4'], 'the session so far stays above it')
  assert.equal(await ipc.emit('cma-island:send', win, 'again'), false, 'one at a time')
  release()
  assert.equal(await sending, true)
  assert.deepEqual([composer().sent.body, composer().awaiting, composer().pending], ['Go on', true, undefined])
  t.mock.timers.tick(C.REPLY_POLL_MS)
  await flush()
  assert.equal(composer().reply.body, 'Reply to: Go on')
})

test('a send that fails after the optimistic line: no sent line, no dots, the error', async (t) => {
  const { ipc, win, composer } = await start(t, { feed: fakeFeed({ failSend: true }) })
  ipc.emit('cma-island:compose', win)
  await flush()
  const sending = ipc.emit('cma-island:send', win, 'Hello')
  assert.deepEqual([composer().sent, composer().awaiting], [{ body: 'Hello' }, true])
  assert.equal(await sending, false)
  assert.deepEqual([composer().sent, composer().awaiting, composer().pending, composer().error], [null, false, undefined, 'send'])
})

// One message, one thread: a send whose answer was lost (it may have landed)
// is sent again with the SAME request id, so the server answers with what the
// first POST made; new words are a new send with a new id.
test('the same words sent again after a failure reuse the request id; new words get a new one', async (t) => {
  const feed = fakeFeed({ failSend: true })
  const { ipc, win } = await start(t, { feed })
  ipc.emit('cma-island:compose', win)
  await flush()
  ipc.emit('cma-island:reset', win)
  await flush()
  assert.equal(await ipc.emit('cma-island:send', win, 'Build me a bot'), false)
  assert.equal(await ipc.emit('cma-island:send', win, 'Build me a bot'), false)
  assert.equal(await ipc.emit('cma-island:send', win, 'Something else'), false)
  const ids = feed.sendOptions.map((o) => o.requestId)
  assert.equal(ids[0], ids[1], 'a retry is the same send')
  assert.notEqual(ids[1], ids[2], 'new words, a new send')
  assert.deepEqual(feed.sendOptions.map((o) => o.newThread), [true, true, true], 'still the new thread it was going to start')
})

test('junk and a closed composer send nothing', async (t) => {
  const { ipc, win, feed } = await start(t)
  assert.equal(await ipc.emit('cma-island:send', win, 'not open'), false)
  ipc.emit('cma-island:compose', win)
  assert.equal(await ipc.emit('cma-island:send', win, '   '), false)
  assert.equal(await ipc.emit('cma-island:send', win, { body: 'x' }), false)
  assert.equal(await ipc.emit('cma-island:send', win, 'hi', { url: 'https://configuremyai.com/' }), false, 'not the island page')
  assert.deepEqual(feed.sends, [])
})

test('a send that fails says so; a reply that never comes stops polling and says so', async (t) => {
  const failing = await start(t, { feed: fakeFeed({ failSend: true }) })
  failing.ipc.emit('cma-island:compose', failing.win)
  assert.equal(await failing.ipc.emit('cma-island:send', failing.win, 'Hello'), false)
  assert.equal(failing.composer().error, 'send')
  failing.island.destroy()
  t.mock.timers.reset()

  const slow = await start(t, { feed: fakeFeed({ replyAfter: Infinity }) })
  slow.ipc.emit('cma-island:compose', slow.win)
  await slow.ipc.emit('cma-island:send', slow.win, 'Hello')
  for (let i = 0; i <= C.REPLY_TIMEOUT_MS / C.REPLY_POLL_MS + 1; i++) {
    t.mock.timers.tick(C.REPLY_POLL_MS)
    await flush()
  }
  assert.equal(slow.composer().awaiting, false)
  assert.equal(slow.composer().error, 'timeout')
})

test('closing gives the keyboard back and trims the window only after the shell has closed', async (t) => {
  const { ipc, win, layout } = await start(t)
  ipc.emit('cma-island:compose', win)
  ipc.emit('cma-island:height', win, 260)
  const open = win.getBounds()
  ipc.emit('cma-island:collapse', win)
  assert.deepEqual([layout().expanded, layout().composing, layout().focused], [false, false, false])
  assert.equal(win.blurs, 1, 'blurred: the previous app is key again')
  assert.equal(win.focusable, false)
  assert.equal(win.getBounds().height, open.height, 'still open-sized while the page closes')
  t.mock.timers.tick(I.CLOSE_TRIM_MS)
  assert.ok(win.getBounds().height < open.height, 'then trimmed')
})

test('on Linux and Windows closing does not blur (that would lower the island under other windows)', async (t) => {
  const { ipc, win } = await start(t, { platform: 'linux' })
  ipc.emit('cma-island:compose', win)
  ipc.emit('cma-island:collapse', win)
  assert.equal(win.blurs, 0)
  assert.equal(win.focusable, false)
})

test('a reply landing after the island closed shows as "New message"', async (t) => {
  // A quiet team (a question would outrank it).
  const calm = widgetStateFrom({ ...fixture, manager: { ...fixture.manager, mood: 'idle', state: { ...fixture.manager.state, waiting: null } }, seats: [] })
  const { ipc, win } = await start(t, { feed: fakeFeed({ replyAfter: 1 }), state: calm })
  ipc.emit('cma-island:compose', win)
  await ipc.emit('cma-island:send', win, 'Ping')
  ipc.emit('cma-island:collapse', win)
  t.mock.timers.tick(C.REPLY_POLL_MS)
  await flush()
  const view = win.sent.filter(([c]) => c === 'cma-island:view').at(-1)[1]
  assert.deepEqual([view.mode, view.chip.label, view.bot.id], ['message', 'New message', 'manager'])
})

test('the global shortcut toggles the composer; the pref changes it; another app\'s combination is reported', async (t) => {
  const electron = fakeElectron({ taken: ['Control+Alt+M'] })
  const { island, prefs, layout } = await start(t, { electron })
  assert.deepEqual([...electron.shortcuts.keys()], ['Control+Alt+Space'])
  electron.shortcuts.get('Control+Alt+Space')()
  assert.equal(layout().composing, true)
  electron.shortcuts.get('Control+Alt+Space')()
  assert.equal(layout().composing, false, 'again: closed')
  prefs.set({ islandShortcut: 'cmd-shift-space' })
  assert.deepEqual([...electron.shortcuts.keys()], ['CommandOrControl+Shift+Space'])
  prefs.set({ islandShortcut: 'ctrl-alt-m' })
  assert.deepEqual([...electron.shortcuts.keys()], [])
  assert.equal(island.shortcutUnavailable(), true)
  prefs.set({ islandShortcut: 'off' })
  assert.equal(island.shortcutUnavailable(), false)
  prefs.set({ islandShortcut: 'ctrl-alt-space' })
  prefs.set({ showIsland: false })
  assert.deepEqual([...electron.shortcuts.keys()], [], 'island hidden: no shortcut')
  prefs.set({ showIsland: true })
  assert.deepEqual([...electron.shortcuts.keys()], ['Control+Alt+Space'])
  island.destroy()
  assert.deepEqual([...electron.shortcuts.keys()], [], 'gone on quit')
})
