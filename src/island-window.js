'use strict'

// The island: a status pill attached to the top or bottom edge of the screen
// (top centre until dragged; wrapped around the notch on a MacBook), showing the bot that needs you — its avatar, name and a state
// chip (Questions, Working…, New message, Needs approval, Failed). Hovering
// or clicking it opens the pending question card right there: lettered
// options with A–D shortcuts, "Something else", Skip and Done, or Approve and
// Decline for an approval. Idle, it stays up as a calm pill — the manager's
// mark and "All quiet" — so "Show Island" visibly means something; only the
// pref hides it.
//
// A second non-activating panel with the dock's flags (widget-window.js),
// at the 'status' level so it sits above ordinary floating windows. It is
// focusable only after a click (hovering shows the card without taking
// focus from whatever the user is typing in), and its renderer is the same
// kind of local, cookie-less, offline page as the dock's, fed validated
// data over IPC. Answers go through the same wrappers as the dock
// (widget-feed.js → /desktop/widget/bots/:id/answer | approval).
//
// The choice of bot, the chip, the layout and the window options are pure
// and unit-tested (test/island-window.test.js); the controller at the bottom
// is the Electron half.

const path = require('node:path')
const crypto = require('node:crypto')
const { pathToFileURL } = require('node:url')
const { validId, focusedBot, dockBots, botById } = require('./widget-state')
const { pendingFromState, actionIn, noticeIn, interruptedIn, voiceMemoUrlIn, conversationFrom } = require('./widget-chat')
const { createNoticeActions } = require('./provider-notice')
const { widgetWindowOptions, validRects, cursorOverRects } = require('./widget-window')
const placement = require('./widget-placement')
const edges = require('./island-placement')
const edgeDrag = require('./edge-drag')
const { displayAt } = edgeDrag
const { validAmbient } = require('./ambient')
const composer = require('./island-composer')
const { createReplyStream } = require('./reply-stream')
const actions = require('./island-actions')
const { attachmentPayload, serverRefusal } = require('./screen-share')
const { activeBots, trackRecency, MAX_STACK } = require('./island-active')
const { createStagedFiles, nativeThumbnail } = require('./staged-files')
const { limitsFrom } = require('./chat-attachments')
const { isAppAssetUrl } = require('./url-policy')

const ISLAND_WIDTH = edges.EXPANDED_WIDTH // the open card
const COMPACT_HEIGHT = edges.PILL_HEIGHT // the floating pill (island.css --pill-h)
const MAX_HEIGHT = 440
const PARTITION = 'cma-island'

function islandWindowOptions ({ platform = process.platform, preload }) {
  const base = widgetWindowOptions({ platform, preload })
  // The envelope for the floating pill at top centre; place() sizes it for
  // where it really is before it is shown.
  const half = Math.ceil(Math.max(ISLAND_WIDTH, edges.COMPACT_WIDTH + edges.HOVER_GROW_W) / 2) + edges.SHOULDER_OPEN
  return {
    ...base,
    width: 2 * (half + edges.PAD),
    height: COMPACT_HEIGHT + edges.HOVER_GROW_H + edges.PAD,
    webPreferences: { ...base.webPreferences, partition: PARTITION },
  }
}

// The chip for a bot's state, or null when there is nothing to say (idle).
function islandChip (bot) {
  if (!bot) return null
  if (bot.state?.status === 'paused') return null
  if (bot.state?.waiting === 'question') return { kind: 'question', label: 'Questions' }
  if (bot.state?.waiting === 'approval') return { kind: 'approval', label: 'Needs approval' }
  switch (bot.mood) {
    case 'working': return { kind: 'working', label: 'Working…' }
    case 'responded': return { kind: 'responded', label: 'New message' }
    case 'failed': return { kind: 'failed', label: 'Failed' }
    case 'waiting': return { kind: 'waiting', label: 'Waiting on you' }
    default: return null
  }
}

// Which bot the island shows: the focused one when it has something to say;
// otherwise the first bot that is waiting on the user (manager, then the
// dock in order, then the rest), so a question never sits unseen behind an
// idle focus.
function islandBot (state) {
  if (!state) return null
  const focused = focusedBot(state)
  if (islandChip(focused)) return focused
  const docked = dockBots(state)
  const rest = state.seats.filter((s) => !s.pinned).map((s) => ({ ...s, id: s.bot_id, isManager: false }))
  return [...docked, ...rest].find((b) => b.state?.waiting && islandChip(b)) || null
}

// avatar: the CFA face from a newer feed (cfa-avatar.js); absent from an older one.
const botView = (bot) => ({ id: bot.id, name: bot.name, avatar_url: bot.avatar_url, avatar_color: bot.avatar_color, avatar_shape: bot.avatar_shape, ...(bot.avatar ? { avatar: bot.avatar } : {}), ...(bot.about ? { about: bot.about } : {}) })

// The calm pill shown when nobody needs the user: the manager's mark and a
// one-word status. With no widget state yet (signed out, or the first fetch
// still in flight) it shows the app's initials and says which.
// What is in progress on the workspace right now (widget-state.js `running`:
// started on the web or the desktop, by a bot or the manager), newest first.
const runningTasks = (state) => (Array.isArray(state?.running) ? state.running : [])
const runningLabel = (n) => `${n} running`

// While work is in progress the Manager's face works, as faces do in the
// chat: the CFA face's own `working` state (rocking, hopping), unless the
// server already has it in a livelier one. Pictures and initials have no
// states; island.css gives them the same beat (widget-tokens.css).
const QUIET_FACES = new Set([undefined, null, '', 'idle', 'sleeping', 'done'])
function workingFace (bot) {
  if (!bot?.avatar || !QUIET_FACES.has(bot.avatar.state)) return bot
  return { ...bot, avatar: { ...bot.avatar, state: 'working' } }
}

// The composer's Tasks list: one row per in-progress item. `meta` says who
// is doing it (the bot) or, failing that, what kind of work it is.
const KIND_LABELS = Object.freeze({
  composer_run: 'Manager',
  chat: 'Chat',
  code_session: 'Code',
  bot_session: 'Bot chat',
  bot_task_run: 'Task',
  upload_batch: 'Upload',
  paused_ai_job: 'Job',
})
function runningView (state) {
  return runningTasks(state).map((t) => ({
    id: t.id,
    title: t.title,
    meta: t.bot_name || KIND_LABELS[t.kind] || 'Task',
    openable: Boolean(t.url),
  }))
}

function islandIdleView (state, { signedIn = null } = {}) {
  const manager = state?.manager
  const bot = manager
    ? botView(manager)
    : { id: null, name: 'Configure My AI', avatar_url: null, avatar_color: null, avatar_shape: 'rounded' }
  // Nobody needs the user, but work is in progress somewhere on the
  // workspace (the web app, the desktop, a bot): the pill says so instead of
  // "All quiet", in the working look.
  const tasks = runningTasks(state)
  if (state && tasks.length && manager?.state?.status !== 'paused') {
    return { idle: false, mode: 'working', bot: workingFace(bot), chip: { kind: 'working', label: runningLabel(tasks.length) }, badge: 0, detail: tasks[0].title, pending: null }
  }
  let label = 'All quiet'
  if (!state) label = signedIn === false ? 'Signed out' : 'Connecting…'
  else if (manager?.state?.status === 'paused') label = 'Paused'
  return { idle: true, mode: 'idle', bot, chip: { kind: state ? 'idle' : 'offline', label }, badge: 0, detail: '', pending: null }
}

// The island's states, from its chip: idle, working, message (a reply, or
// a failure to read), question (a question, or a bot waiting on the user),
// approval, and recording (the screen is being looked at). Each has its own
// compact look, and moving between them is the mode swap (island-view.js).
const MODES = Object.freeze(['idle', 'working', 'message', 'question', 'approval', 'recording'])
const MODE_OF_CHIP = Object.freeze({
  idle: 'idle',
  offline: 'idle',
  working: 'working',
  responded: 'message',
  failed: 'message',
  question: 'question',
  waiting: 'question',
  approval: 'approval',
  screen: 'recording',
  open: 'idle',
})
const islandMode = (chip) => MODE_OF_CHIP[chip?.kind] || 'idle'

// Hovering a message or a question previews it (the card), after a beat.
const PREVIEW_MODES = Object.freeze(['message', 'question'])
const previews = (view) => Boolean(view && !view.idle && PREVIEW_MODES.includes(view.mode))

// What the island renderer is sent: the bot that needs the user, or the idle
// pill. Never null — whether the island shows at all is the pref's call.
// badge: how many things the bot has for the user (the avatar's badge).
// The bot whose chat is open in the widget, and nothing else going on: it
// still leads the island (the dock's open face), calmly.
const OPEN_CHIP = Object.freeze({ kind: 'open', label: 'Chatting' })

// Who leads the pill: the focused bot when it has something to say, or a
// bot waiting on the user (islandBot — a question never sits unseen); else
// the most recently active dock bot (island-active.js), the widget's open
// chat included.
function leadBot (state, active) {
  return islandBot(state) || (active[0] && botById(state, active[0].id)) || null
}

// The island's approval card is built from the widget state, which knows a
// Manager proposal is waiting but not whether it may be always-allowed;
// the Manager's conversation does (pending.always_allow). Merged in when
// that conversation's pending is this same card.
function withAlwaysAllow (view, conversation, managerId) {
  const pending = view && view.pending
  const other = conversation && conversation.pending
  if (!pending || pending.kind !== 'approval' || !managerId || view.bot.id !== managerId) return view
  if (!other || other.kind !== 'approval' || String(other.id) !== String(pending.id) || other.always_allow !== true) return view
  return { ...view, pending: { ...pending, always_allow: true, always_allow_label: other.always_allow_label || 'Always allow' } }
}

function islandView (state, options = {}) {
  const active = activeBots(state, options)
  const bot = leadBot(state, active)
  let chip = islandChip(bot) || (bot && active.some((f) => f.id === bot.id) ? OPEN_CHIP : null)
  // A bot working while other things run too: the count, so the status
  // reflects everything in progress, not just the one bot.
  const tasks = runningTasks(state)
  if (chip?.kind === 'working' && tasks.length > 1) chip = { kind: 'working', label: runningLabel(tasks.length) }
  if (!bot || !chip) return islandIdleView(state, options)
  return {
    idle: false,
    mode: islandMode(chip),
    bot: botView(bot),
    chip,
    badge: Math.min(Math.max(Math.trunc(Number(bot.needs_count)) || 0, 0), 99),
    detail: bot.state.detail,
    pending: pendingFromState(bot),
  }
}

// The active row (island-active.js): the other active dock faces behind
// the lead, most recent first — up to MAX_STACK faces with the lead, and
// "+N" for the rest — each with the dock's badge fields. Applied last, so
// a "New message", a recording or the screen indicator keeps the row.
function withActiveRow (view, active) {
  if (!view) return view
  const others = (active || []).filter((f) => f.id !== view.bot?.id)
  const faces = others.slice(0, MAX_STACK - 1)
  return { ...view, stack: { faces, more: others.length - faces.length } }
}

// A reply that has just arrived (the widget's "response arrived" event):
// the island says "New message" for that bot — unless something more urgent
// (a question, an approval, the screen being viewed) is already showing —
// until the user opens it, or the bot moves on in the feed.
const NEW_MESSAGE_CHIP = Object.freeze({ kind: 'responded', label: 'New message' })
function withArrival (view, arrival, state) {
  if (!view || !arrival || view.capturing) return view
  if (!view.idle && !['idle', 'working', 'message'].includes(view.mode)) return view
  const bot = arrival.botId === 'manager' ? state?.manager && { ...state.manager, id: 'manager' } : (state?.seats || []).map((s) => ({ ...s, id: s.bot_id })).find((s) => s.id === arrival.botId)
  if (!bot) return view
  return { idle: false, mode: 'message', bot: botView(bot), chip: NEW_MESSAGE_CHIP, badge: view.bot?.id === bot.id ? view.badge || 0 : 0, detail: bot.state?.detail || '', pending: null }
}

// A "New message" the user has opened (the island clicked into, its card
// opened, or that bot's dock chat): dismissed per bot, keyed by the message
// it was for. The feed still says 'responded' until the server marks it read,
// so without this the chip and the dot came back on the next poll or ping.
// A responded bot whose message is still the dismissed one is drawn calm (no
// chip, badge 0); a new message shows again.
const messageKey = (bot) => (bot && bot.state && (bot.state.message_id || bot.state.thread_id)) || null
function withDismissals (state, dismissed) {
  if (!state || !dismissed || !dismissed.size) return state
  const keyFor = (id, bot) => messageKey(id === 'manager' ? state.manager : bot)
  const quiet = (id, bot) => Boolean(bot) && bot.mood === 'responded' && dismissed.has(id) && dismissed.get(id) === keyFor(id, bot)
  const calm = (bot) => ({ ...bot, mood: 'idle', needs_count: 0 })
  return {
    ...state,
    manager: quiet('manager', state.manager) ? calm(state.manager) : state.manager,
    seats: Array.isArray(state.seats) ? state.seats.map((seat) => (quiet(seat.bot_id, seat) ? calm(seat) : seat)) : state.seats,
  }
}

// While the widget's Share screen is capturing (screen-share.js), the pill
// says so, whatever else it was showing: the user always sees when their
// screen is being looked at.
// Recording (the actions menu's Record screen or Voice note): the pill says
// so with the red dot and a timer, and a click stops it. `elapsedMs` is
// how long it had run when sent; the page counts on from there.
function withRecording (view, recording, now = Date.now()) {
  if (!view || !recording) return view
  const label = recording.kind === 'voice' ? 'Voice note' : 'Recording'
  return { ...view, mode: 'recording', chip: { kind: 'recording', label }, recording: { kind: recording.kind === 'voice' ? 'voice' : 'screen', elapsedMs: Math.max(0, now - recording.startedAt) } }
}

const SCREEN_CHIP = Object.freeze({ kind: 'screen', label: 'Viewing your screen' })
function withScreenIndicator (view, capturing) {
  if (!view || !capturing) return view
  return { ...view, mode: 'recording', chip: SCREEN_CHIP, capturing: true }
}

const overlap = (a, b) => Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)) *
  Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y))

// Which display the island goes on: the one the main window is mostly on,
// while it is on any display at all; otherwise the primary. A display that
// was unplugged is no longer in the list, so the island follows the main
// window (which the OS moves) or falls back to the primary — never off
// screen.
function islandDisplay ({ displays = [], primary, mainBounds }) {
  if (mainBounds) {
    let best = null
    let bestArea = 0
    for (const d of displays) {
      const area = overlap(d.bounds, mainBounds)
      if (area > bestArea) { best = d; bestArea = area }
    }
    if (best) return best
  }
  return primary || displays[0] || null
}

// The "Show Island" checkbox for the app menu (menu.js), wired straight to
// the pref, and the reverse sync: the tray (or anything else) changing the
// pref ticks or unticks it here.
const ISLAND_MENU_ID = 'show-island'
function islandMenuItem (prefs) {
  return {
    id: ISLAND_MENU_ID,
    label: 'Show Island',
    type: 'checkbox',
    checked: Boolean(prefs.get().showIsland),
    // Electron flips the item before calling click, so item.checked is what
    // the user asked for.
    click: (item) => prefs.set({ showIsland: Boolean(item?.checked) }),
  }
}
function syncIslandMenuItem (menu, prefs) {
  const apply = (p) => {
    const item = menu && typeof menu.getMenuItemById === 'function' ? menu.getMenuItemById(ISLAND_MENU_ID) : null
    if (item) item.checked = Boolean(p.showIsland)
  }
  apply(prefs.get())
  return prefs.onChange(apply)
}

// ---------------------------------------------------------------------------
// The Electron half
// ---------------------------------------------------------------------------

const HTML_PATH = path.join(__dirname, 'island.html')
const HTML_URL = pathToFileURL(HTML_PATH).href
const HOVER_PREVIEW_MS = 300 // a message or question previews after this much hover
const HOVER_LEAVE_MS = 100 // and goes this long after the pointer leaves
// Closing, the page takes the content out (280ms) and then the shell
// (~260ms); the window keeps its open size until then and is trimmed after.
const CLOSE_TRIM_MS = 600
// A cable ping (or a send from the dock): the open composer's Manager thread
// refetches this long after the last one of a burst.
const MANAGER_REFRESH_MS = 200
const DISPLAY_SETTLE_MS = 300
const MAX_MISSED_MOVES = 3
const POINTER_POLL_MS = 33
// macOS: how long a click that made the island key without opening it (a
// drag, an empty spot) keeps the keyboard before handing it back.
const STRAY_KEY_MS = 400

// Where the island goes, and its window: the saved place (or the one a drag
// is proposing) resolved against the connected displays — the saved display
// while it is there, else the same edge on the fallback display — and the
// envelope and pill for it (island-placement.js). `height` is the pill's
// natural height while open on the card; 0 when compact.
function islandPlace ({ saved, displays, fallback, height = 0, platform = process.platform, simulateNotch = null }) {
  const at = edges.resolvePlace(saved, displays, fallback)
  if (!at) return null
  const notch = edges.notchFor(at.display, { platform, simulate: simulateNotch })
  const geometry = edges.islandGeometry({ display: at.display, edge: at.edge, offsetX: at.offsetX, notch, height, maxHeight: MAX_HEIGHT })
  return { ...at, notch, ...geometry }
}

const sameBounds = (a, b) => Boolean(a && b) && a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height

// The actions menu's helpers, injected (main.js wires them; tests fake them):
//   screenShare   — screen-share.js broker (shared with the dock)
//   recorder      — recorder.js ({ start(kind), stop() })
//   pickFile()    — the native open dialog; resolves paths (or one, or null)
//   statFile(p)   — { isFile, size } or null
//   readFile(p)   — the file's bytes (a Buffer), for the upload
//   openLink(url) — a reply's link or an attachment, in the browser
//   copyText(t)   — Copy on a code block or table
//   showInFolder(p), openScreenSettings()
//   localTools()  — "Allow Bots to Ask to Use This Computer" is on
function createIslandController ({ store, prefs, feed, getMainWindow, openBot, openApp = () => {}, avatarCss = null, chatCss = null, screenShare = null, recorder = null, pickFile = async () => null, statFile = () => null, readFile = async () => null, openLink = () => {}, fetchAudio = async () => null, fetchLinkPreview = async () => null, fetchComposerMenu = async () => null, runtimeSignIn = async () => null, noticeActions = null, copyText = () => {}, showInFolder = () => {}, openScreenSettings = () => {}, localTools = () => true, haptics = null, onSent = () => {}, platform = process.platform, env = process.env, devOverrides = false, electron = require('electron') }) {
  const { BrowserWindow, screen, session, globalShortcut } = electron

  // --- Shared across every display's island ---------------------------------------
  // The island is on every display (one window each, below). They show the
  // same thing — the view, the active row, the Manager composer's
  // conversation — and only one is open at a time. What belongs to a window
  // (its place, its open card, a drag, its click-through) is its surface.
  let view = null
  let settleTimer = null

  // A reply that just arrived ({ botId, mood }: the bot's mood then), shown
  // as "New message" until the user opens it or the bot moves on.
  let arrival = null
  // Messages the user has opened, by bot (withDismissals): botId → its key.
  const dismissed = new Map()
  // The bot whose "New message" card is open on an island, dismissed once
  // it closes (dismissing at once would swap the card for the calm pill).
  let seenBotId = null
  // The widget's open chat and each active dock bot's last step up
  // (island-active.js trackRecency): the active row's order.
  let openBotId = null
  let recency = {}
  // The Manager composer (island-composer.js): open, the Manager's
  // conversation, what the user sent, and whether a reply is on its way.

  // The Manager composer (island-composer.js): the Manager's conversation,
  // what the user sent, and whether a reply is on its way. Which island it is
  // open on is that surface's `composing`.
  let managerConversation = null
  // The Manager proposal last looked up for "Always allow" (sync).
  let allowProbe = null
  // "New session" in the composer: nothing shown, and the next send starts a
  // new Manager thread (POST … { new_thread: true }) instead of the latest.
  let managerFresh = false
  let sent = null
  let awaiting = false
  // What Enter just sent, while the POST is still out: drawn at once as the
  // sent line with the typing dots under it, so the island never sits blank
  // between Enter and the server's answer. Null once it has answered.
  let pendingSend = null
  // The send that failed (its words, whether it was a new thread, its
  // request id): sending the same words again reuses the id, so the server
  // answers with what the first POST made if it did land — never a second
  // thread for one message.
  let failedSend = null
  let composeError = null
  let replyTimer = null
  let replyDeadline = 0
  // Refetches of the Manager thread: the newest one asked for (an older
  // answer is dropped), a send on its way, and the refresh a ping asks for
  // (one fetch at a time, once for a burst).
  let managerSeq = 0
  let managerSending = 0
  let refreshTimer = null
  let refreshing = false
  let refreshAgain = false

  // The reply as it streams in (reply-stream.js): { id, body, streaming }.
  let liveReply = null
  const replyStream = createReplyStream({
    // No streaming transport (or the feed is gone): behave as a stream that
    // never opened, so the poll below takes over.
    open: (input) => {
      const handle = feed?.openStream?.(input)
      if (handle) return handle
      queueMicrotask(() => { input.onStatus(0); input.onEnd() })
      return { close () {} }
    },
    onUpdate: (reply) => {
      if (!awaiting) return
      liveReply = { ...reply, streaming: true }
      pushComposer()
    },
    onDone: (reply) => {
      if (!awaiting) return
      awaiting = false
      stopReplyPoll()
      if (reply.body) liveReply = { id: reply.id, body: reply.body, streaming: false }
      else liveReply = null
      if (!reply.body) composeError = 'timeout'
      if (!composingSurface()) {
        arrival = { botId: composer.MANAGER_ID, mood: store.get()?.manager?.mood }
        sync()
      }
      pushComposer()
      // The conversation as the server has it now (the lines above the next send).
      loadManager()
    },
    onFallback: () => {
      // Poll for it, as before; what streamed so far gives way to the whole reply.
      liveReply = null
      if (awaiting) startReplyPoll({ keepDeadline: true })
      pushComposer()
    },
  })

  // The global shortcut registered now, and whether the OS refused it.
  let registeredShortcut = null
  let shortcutTaken = false
  // The actions menu: what is attached (the screenshot itself is held by the
  // broker, for the Manager), a recording just saved, a notice, whether a
  // dialog or overlay we opened has the focus (so the island stays open),
  // and a recording in progress.
  let attachedShot = null
  // Files for the next message (attached, dropped, pasted): the bytes stay
  // here, the page sees names, sizes and thumbnails (staged-files.js).
  const staged = createStagedFiles({ thumbnail: nativeThumbnail(electron.nativeImage) })
  // What is going up right now, shown on the sent line until the server answers.
  let outgoing = null
  let savedRecording = null
  let notice = null
  let holdOpen = 0
  let recording = null
  let ambient = null // ambient.js: the screen locked / asleep, reduced transparency

  // Wayland: the compositor places windows (see the README's Hyprland rules).
  const canDrag = !placement.likelyWayland(platform, env)
  let capturing = false

  // A notch to draw on a display that has none: development and the Linux
  // recordings only (CMA_SIMULATE_NOTCH=185x32, unpackaged builds).
  const simulateNotch = devOverrides ? edges.parseNotch(env.CMA_SIMULATE_NOTCH) : null

  const islandSession = session.fromPartition(PARTITION)
  islandSession.setPermissionRequestHandler((_c, _p, callback) => callback(false))
  islandSession.setPermissionCheckHandler(() => false)

  function fallbackDisplay (displays) {
    const main = getMainWindow()
    const mainBounds = main && !main.isDestroyed() && !main.isMinimized?.() ? main.getBounds() : null
    return islandDisplay({ displays, primary: screen.getPrimaryDisplay(), mainBounds })
  }

  // The display the main window is on (else the primary): its island stands
  // in for a saved place whose display is gone.
  const isPrimary = (display) => fallbackDisplay(screen.getAllDisplays())?.id === display.id

  // Every display's island, by display id, while the island is shown.
  const surfaces = new Map()
  // The island the composer was last opened on.
  let activeKey = null
  const aliveSurfaces = () => [...surfaces.values()].filter((s) => s.alive())
  const composingSurface = () => aliveSurfaces().find((s) => s.isComposing()) || null
  const primarySurface = () => {
    const d = fallbackDisplay(screen.getAllDisplays())
    return (d && surfaces.get(d.id)?.alive() ? surfaces.get(d.id) : null) || aliveSurfaces()[0] || null
  }
  const activeSurface = () => composingSurface() || (activeKey !== null && surfaces.get(activeKey)?.alive() ? surfaces.get(activeKey) : null) || primarySurface()
  const surfaceUnderCursor = () => {
    const d = displayAt(screen.getAllDisplays(), screen.getCursorScreenPoint())
    return (d && surfaces.get(d.id)?.alive() ? surfaces.get(d.id) : null) || primarySurface()
  }
  const surfaceOf = (event) => aliveSurfaces().find((s) => s.owns(event)) || null
  const everySurface = (fn) => { for (const s of [...surfaces.values()]) fn(s) }

  // One display's island: its window, its place on that display (saved per
  // display), its open card or composer, its drag and its click-through.
  function createSurface (displayId) {
    let win = null
    let expanded = false
    let focused = false
    let composing = false
    let height = COMPACT_HEIGHT
    let collapseTimer = null
    let previewTimer = null
    let holdHeight = 0
    let trimTimer = null
    let pointerTimer = null
    // Where it is right now (islandPlace), and a drag in progress: where the
    // pill's centre and the pointer were at the start, and the place it is
    // proposing (saved on the drop).
    let current = null
    let drag = null
    let missedMoves = 0
    let draggable = canDrag
    // Click-through outside the pill and its card (the page reports them).
    let rects = []
    let ignoring = null
    // macOS: focusable while the pointer is over the island (see
    // pointerFocusable below).
    let pointerFocusable = false
    let strayKeyTimer = null
    // The web app's chat tokens and the CFA avatar stylesheet, once per URL
    // per window.
    let sentChatCssUrl = null
    let sentCssUrl = null

    const alive = () => Boolean(win && !win.isDestroyed())
    const send = (channel, payload) => { if (alive()) win.webContents.send(channel, payload) }
    const display = () => screen.getAllDisplays().find((d) => d.id === displayId) || null

    // This display's saved place; else top centre. (A place saved before
    // there was one per display: on its display, or — where that display is
    // gone — on the main window's, as it always was.)
    function savedPlace (d) {
      const p = prefs.get()
      const own = edges.placeFor(p.islandPlaces, d)
      if (own) return own
      // Places saved before there was one per display (islandEdge alone):
      // used until the first drag on any display makes the per-display ones.
      if (!p.islandEdge || p.islandPlaces.length > 0) return null
      if (edgeDrag.findDisplay([d], p.islandEdge)) return p.islandEdge
      return isPrimary(d) && !screen.getAllDisplays().some((x) => edgeDrag.findDisplay([x], p.islandEdge)) ? p.islandEdge : null
    }

    function resolve () {
      const d = display()
      if (!d) return null
      return islandPlace({
        saved: drag ? drag.place : savedPlace(d),
        displays: [d],
        fallback: d,
        height: expanded ? height : holdHeight,
        platform,
        simulateNotch,
      })
    }

    // Size and move the window for where the island is (once — the pill's own
    // motion happens inside it) and tell the page where the pill sits.
    function place () {
      if (!alive()) return
      const next = resolve()
      if (!next) return
      current = next
      if (!sameBounds(win.getBounds(), next.window)) win.setBounds(next.window)
      send('cma-island:layout', {
        expanded,
        focused,
        composing,
        draggable,
        dragging: Boolean(drag),
        snapped: Boolean(drag && drag.snapped),
        pill: { ...next.pill, screenX: next.window.x + next.pill.centre },
      })
    }

    // --- Dragging: the pill slides along the edge under the pointer, flips to
    // the other edge past the display's middle, and is caught by the centre
    // magnet; the drop is saved.
    function dragStart (point) {
      if (!draggable || !alive()) return
      clearTimeout(collapseTimer)
      clearTimeout(previewTimer)
      if (expanded || focused) collapse()
      if (!current) place()
      if (!current) return
      drag = { startCentre: edges.screenCentre(current), startPoint: point, place: null, snapped: false }
      missedMoves = 0
      setIgnore(false)
    }

    function dragMove (point) {
      if (!drag || !alive()) return
      // Its own display's island: the pointer may wander onto another screen,
      // but the pill only slides along this one (that screen has its own).
      const d = display()
      if (!d) return
      const at = edges.dragPlace({ display: d, startCentre: drag.startCentre, startPoint: drag.startPoint, point })
      const before = drag.place
      drag.place = { displayId: d.id, displayBounds: d.bounds, edge: at.edge, offsetX: at.offsetX }
      // Haptics: the magnet catching it; carried over to the other edge.
      if (at.snapped && !drag.snapped) haptics?.play('snap')
      else if (before && before.edge !== at.edge) haptics?.play('flip')
      drag.snapped = at.snapped
      place()
      // A platform that ignores client positioning: stop trying, put it back.
      if (placement.landed(current.window, win.getBounds())) missedMoves = 0
      else if (++missedMoves >= MAX_MISSED_MOVES) {
        draggable = false
        drag = null
        place()
      }
    }

    function dragEnd (point) {
      if (!drag || !alive()) return
      dragMove(point)
      if (!drag) return
      const at = drag.place
      const snapped = drag.snapped
      drag = null
      if (at) prefs.set({ islandEdge: at, islandPlaces: edges.rememberPlace(prefs.get().islandPlaces, at) })
      // Let go on the centre snap point: the firmer tick.
      if (snapped) haptics?.play('drop')
      place()
    }

    function setIgnore (ignore) {
      if (!alive() || ignoring === ignore) return
      ignoring = ignore
      win.setIgnoreMouseEvents(ignore, { forward: true })
    }

    function pollPointer () {
      if (!alive() || !win.isVisible()) return
      if (drag || focused) return setIgnore(false)
      const over = cursorOverRects(screen.getCursorScreenPoint(), win.getBounds(), rects)
      setIgnore(!over)
      pointerFocus(over)
    }

    // macOS: the island is a non-activating panel, and a click makes a
    // focusable one the key window by itself, without making the app
    // frontmost. So it is focusable while the pointer is over it: the click
    // that opens, reads or answers it gives it the keyboard right there, and
    // nothing calls focus(), which can bring the whole app forward and send
    // macOS to the Space the main window is on. Elsewhere unchanged.
    function pointerFocus (over) {
      if (platform !== 'darwin' || focused || pointerFocusable === over) return
      pointerFocusable = over
      win.setFocusable(over)
    }

    // The keyboard for the island's own input, never the app's activation:
    // on macOS, when the click already made it key (above) there is nothing
    // to do; focus() is only for when no click did — the global shortcut.
    function takeKeyboard () {
      win.setFocusable(true)
      pointerFocusable = true
      if (platform === 'darwin' && typeof win.isFocused === 'function' && win.isFocused()) return
      win.focus()
    }

    // The arrival while it still holds: the bot is still there and has not

    function collapse () {
      clearTimeout(collapseTimer)
      clearTimeout(previewTimer)
      if (!alive()) return
      if (!expanded && !focused) return
      const wasOpen = expanded
      const wasComposing = composing
      expanded = false
      composing = false
      // Give the keyboard back. On macOS the island is a non-activating
      // panel, so resigning key leaves the app the user was in frontmost.
      // Elsewhere blur() lowers the window (X11 Deactivate), which would push
      // the always-on-top island under other windows: not focusable is enough
      // there, and the next click elsewhere takes the keyboard.
      if (focused) {
        focused = false
        if (platform === 'darwin' && typeof win.blur === 'function') win.blur()
      }
      win.setFocusable(false)
      pointerFocusable = false
      // Keep the open size until the page has closed the shell, then trim.
      clearTimeout(trimTimer)
      if (wasOpen) {
        holdHeight = height
        trimTimer = setTimeout(() => {
          holdHeight = 0
          place()
        }, CLOSE_TRIM_MS)
      }
      place()
      // A card closed on a "New message", or the composer closed on the
      // Manager's reply: read, so not news again.
      if ((wasOpen && seenBotId) || wasComposing) {
        const id = seenBotId
        seenBotId = null
        dismissMessage(id, wasComposing ? composer.MANAGER_ID : null)
      }
    }

    // The window's half of opening the composer: open, focused, in front.
    function beginComposing () {
      clearTimeout(previewTimer)
      clearTimeout(collapseTimer)
      clearTimeout(trimTimer)
      holdHeight = 0
      if (!composing) haptics?.play('expand')
      composing = true
      expanded = true
      if (!win.isVisible()) win.showInactive()
      if (!focused) {
        focused = true
        takeKeyboard()
      }
    }

    // A dialog or overlay we opened gave the focus back.
    function refocus () {
      if (alive() && composing) takeKeyboard()
    }

    function expand ({ focus }) {
      clearTimeout(collapseTimer)
      if (!alive() || !view || view.idle) return
      expanded = true
      if (view.mode === 'message') seenBotId = view.bot.id
      if (focus && !focused) {
        focused = true
        takeKeyboard()
      }
      place()
    }

    function create () {
      win = new BrowserWindow(islandWindowOptions({ platform, preload: path.join(__dirname, 'island-preload.js') }))
      win.setAlwaysOnTop(true, 'status')
      win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true })
      if (platform === 'darwin') win.excludedFromShownWindowsMenu = true
      win.webContents.on('will-navigate', (event) => event.preventDefault())
      win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
      win.on('blur', () => { if (!holdOpen) collapse() })
      // macOS: a click that made the island key without opening anything (a
      // drag of the pill, a click on empty space) hands the keyboard back to
      // the app the user was in, a moment later.
      win.on('focus', () => {
        if (platform !== 'darwin' || focused) return
        clearTimeout(strayKeyTimer)
        strayKeyTimer = setTimeout(() => {
          if (alive() && !focused && typeof win.isFocused === 'function' && win.isFocused() && typeof win.blur === 'function') win.blur()
        }, STRAY_KEY_MS)
      })
      win.on('closed', () => {
        win = null
        drag = null
        current = null
        sentCssUrl = null
        sentChatCssUrl = null
        composing = false
        expanded = false
        focused = false
        rects = []
        ignoring = null
        clearInterval(pointerTimer)
        pointerTimer = null
      })
      win.once('ready-to-show', () => {
        if (!alive()) return
        place()
        if (view) win.showInactive()
      })
      win.loadFile(HTML_PATH)
      pointerTimer = setInterval(pollPointer, POINTER_POLL_MS)
      pointerTimer.unref?.()
    }

    // Shown whenever the pref is on: the bot that needs the user, or the idle
    // pill. (It used to show only while a bot had something to say, and only

    // What the controller's view is now, on this window.
    function applyView (pendingChanged) {
      if (!view) {
        if (alive()) {
          collapse()
          win.hide()
        }
        return
      }
      if (!alive()) return create()
      if ((pendingChanged || view.idle) && expanded && !focused) collapse()
      send('cma-island:view', view)
      pushAvatarCss()
      pushChatCss()
      if (!win.isVisible()) {
        place()
        win.showInactive()
      }
    }

    // The web app's chat tokens (chat-tokens.js), once per URL per window: the
    // composer wears the web composer's look. Without them, island.css's
    // bundled values.
    function pushChatCss () {
      const url = store.get()?.chat_css_url
      if (!chatCss || !url || url === sentChatCssUrl) return
      chatCss.get(url).then((css) => {
        if (!css || !alive() || store.get()?.chat_css_url !== url) return
        sentChatCssUrl = url
        send('cma-island:chat-css', { url, css })
      }).catch(() => {})
    }

    // The CFA avatar stylesheet, once per URL per window (avatar-css.js).
    function pushAvatarCss () {
      const url = store.get()?.avatar_css_url
      if (!avatarCss || !url || url === sentCssUrl) return
      avatarCss.get(url).then((css) => {
        if (!css || !alive() || store.get()?.avatar_css_url !== url) return
        sentCssUrl = url
        send('cma-island:avatar-css', { url, css })
      }).catch(() => {})
    }

    // A display added, removed, rescaled, rotated, or its menu bar / taskbar
    // moved: place now (re-homed to the same edge if its display went, kept
    // inside the work area if it shrank), and again once the OS has finished


    // The page said it is ready (it also does after a reload): everything again.
    function ready () {
      sentCssUrl = null
      sentChatCssUrl = null
      if (view) send('cma-island:view', view)
      pushAvatarCss()
      pushChatCss()
      if (composing) send('cma-island:composer', composerPayload())
      if (ambient) send('cma-island:ambient', ambient)
      place()
    }

    function setHeight (value) {
      const next = Math.round(Number(value))
      if (!Number.isFinite(next)) return
      height = Math.min(Math.max(next, COMPACT_HEIGHT), MAX_HEIGHT)
      if (expanded) place()
    }

    // The pill (and its card, while open): where the window takes the mouse.
    function setRects (input) {
      if (alive()) rects = validRects(input, win.getBounds())
    }

    // Hover: a message or a question previews (the card, without taking
    // focus) after HOVER_PREVIEW_MS; leaving closes it HOVER_LEAVE_MS later,
    // unless the user clicked into it. Other states just lift (the page).
    function hover (inside) {
      if (drag) return
      clearTimeout(previewTimer)
      if (inside === true) haptics?.play('hover', 'island')
      else haptics?.leave('island')
      if (inside === true) {
        clearTimeout(collapseTimer)
        if (!expanded && previews(view)) previewTimer = setTimeout(() => { if (previews(view)) expand({ focus: false }) }, HOVER_PREVIEW_MS)
        return
      }
      if (focused) return
      clearTimeout(collapseTimer)
      collapseTimer = setTimeout(collapse, HOVER_LEAVE_MS)
    }

    function dragPhase (d) {
      if (d.phase === 'start') dragStart(d)
      else if (d.phase === 'move') dragMove(d)
      else dragEnd(d)
    }

    // Alt + arrows on the focused bar: along the edge, or to the other one.
    function keyboardMove (input) {
      if (drag || !draggable || !current) return
      const from = { displayId: current.display.id, displayBounds: current.display.bounds, edge: current.edge, offsetX: current.offsetX }
      const next = edges.keyboardMove(from, input)
      if (!next) return
      prefs.set({ islandEdge: next, islandPlaces: edges.rememberPlace(prefs.get().islandPlaces, next) })
      place()
    }

    // The card, focused: a click into it, or the composer's "Answer".
    function activate () {
      composing = false
      expand({ focus: true })
    }

    function owns (event) {
      if (!alive() || event.sender !== win.webContents) return false
      const url = (event.senderFrame && event.senderFrame.url) || event.sender.getURL()
      return url === HTML_URL
    }

    function destroy () {
      clearTimeout(collapseTimer)
      clearTimeout(previewTimer)
      clearTimeout(trimTimer)
      clearTimeout(strayKeyTimer)
      clearInterval(pointerTimer)
      if (alive()) win.destroy()
    }

    return {
      id: displayId,
      alive,
      owns,
      create,
      applyView,
      place,
      collapse,
      beginComposing,
      refocus,
      send,
      ready,
      setHeight,
      setRects,
      hover,
      dragPhase,
      keyboardMove,
      activate,
      destroy,
      isComposing: () => composing,
      isOpen: () => expanded,
      isDraggable: () => draggable,
      window: () => (alive() ? win : null),
    }
  }

  // The arrival while it still holds: the bot is still there and has not
  // started on something new (working, or waiting on the user).
  function arrivalFor (state) {
    if (!arrival) return null
    const bot = arrival.botId === 'manager' ? state?.manager : (state?.seats || []).find((s) => s.bot_id === arrival.botId)
    if (!bot || bot.state?.waiting || (bot.mood === 'working' && arrival.mood !== 'working')) arrival = null
    return arrival
  }

  // --- The Manager composer ---------------------------------------------------

  function managerView () {
    const manager = store.get()?.manager
    return manager ? botView({ ...manager, id: composer.MANAGER_ID }) : null
  }

  // While a send is out, the session is everything so far (nothing to slice
  // at yet) and the sent line has no reply: never an earlier answer to the
  // same words.
  function composerState () {
    const v = composer.composerView({ manager: managerView(), conversation: managerConversation, sent: pendingSend === null ? sent : null, awaiting, error: composeError, live: liveReply, fresh: managerFresh })
    return pendingSend === null ? v : { ...v, sent: { body: pendingSend }, awaiting: true, reply: null, pending: true }
  }

  function composerPayload () {
    return {
      ...composerState(),
      attachments: actions.attachmentsView({ screenshot: attachedShot, files: staged.view(composer.MANAGER_ID), saved: savedRecording, notice }),
      ...(outgoing ? { outgoing } : {}),
      screenshots: screenshotsAvailable(),
      files: filesAvailable(),
      revealLabel: platform === 'darwin' ? 'Show in Finder' : platform === 'win32' ? 'Show in Explorer' : 'Show in Folder',
      // The Tasks button beside "Open in app": what is in progress now.
      running: runningView(store.get()),
      // A question or an approval the island can answer: a way to its card
      // from here, by keyboard as well as by hover.
      waiting: view && !view.idle && view.pending && view.pending.actionable
        ? { bot: view.bot.name, kind: view.pending.kind === 'approval' ? 'approval' : 'question', prompt: String(view.pending.prompt || '').slice(0, 200) }
        : null,
    }
  }

  // The composer's state goes to every island; only the one it is open on
  // shows it.
  function pushComposer () {
    const payload = composerPayload()
    everySurface((s) => s.send('cma-island:composer', payload))
  }

  // The Manager thread the composer talks in (widget-chat.js keeps the
  // conversation's url only when it is on our origin), or null.
  const managerThreadUrl = () => managerConversation?.url || null

  // The Manager's latest thread, its newest composer.HISTORY messages.
  const fetchManager = () => Promise.resolve(feed?.conversation?.(composer.MANAGER_ID, null, { limit: composer.HISTORY })).catch(() => null)

  async function loadManager () {
    // After "New session" there is nothing to load until the next send.
    if (managerFresh) { pushComposer(); return null }
    const seq = ++managerSeq
    const next = await fetchManager()
    if (next && !managerFresh && seq === managerSeq) managerConversation = next
    pushComposer()
    return next
  }

  // A cable ping, or a send from the dock (main.js): the open composer's
  // Manager thread refetches — once for a burst, one fetch at a time. A ping
  // that names another conversation (another member's Manager thread, a
  // bot's session) is not for the island; only while this thread's id is not
  // known yet does the seat decide.
  function refreshComposer (ping) {
    if (!composingSurface() || managerFresh) return false
    const chatId = validId(ping?.chatId)
    const botId = validId(ping?.botId)
    const manager = Boolean(botId) && (botId === composer.MANAGER_ID || botId === store.get()?.manager?.id)
    const open = managerConversation?.conversation_id
    if (chatId && open) { if (chatId !== open) return false } else if (botId && !manager) return false
    clearTimeout(refreshTimer)
    refreshTimer = setTimeout(refreshManager, MANAGER_REFRESH_MS)
    refreshTimer.unref?.()
    return true
  }

  async function refreshManager () {
    refreshTimer = null
    // The island's own send brings its conversation back with it.
    if (!composingSurface() || managerFresh || managerSending) return
    // A reply on its way has its own stream, or its own poll: only the poll
    // is hurried along.
    if (awaiting) {
      if (replyTimer) pollReply()
      return
    }
    if (refreshing) { refreshAgain = true; return }
    refreshing = true
    const seq = ++managerSeq
    const next = await fetchManager()
    refreshing = false
    if (refreshAgain) {
      refreshAgain = false
      refreshComposer()
    }
    if (!next || seq !== managerSeq || managerFresh || managerSending || awaiting || !composingSurface()) return
    const previous = managerConversation
    managerConversation = next
    // The session went on elsewhere: what the island sent is history now.
    if (sent && composer.movedOn(sent, next)) {
      sent = null
      liveReply = null
      composeError = null
    }
    // Sent from the dock or the app and not answered yet: its reply is
    // followed here as the island's own would be.
    const elsewhere = sent ? null : composer.sentElsewhere(previous, next)
    if (elsewhere) {
      sent = elsewhere
      liveReply = null
      composeError = null
      awaiting = true
      replyDeadline = Date.now() + composer.REPLY_TIMEOUT_MS
      if (!replyStream.start({ botId: composer.MANAGER_ID, conversationId: next.conversation_id })) startReplyPoll({ keepDeadline: true })
    }
    pushComposer()
  }

  // A send from the composer. A refetch that overlaps it may not have the
  // message, so its answer is dropped (managerSeq), and the dock's open chat
  // hears of it once the server has it (main.js).
  async function sendFromComposer (s, text) {
    managerSending++
    managerSeq++
    let ok = false
    try {
      ok = await sendToManager(s, text)
    } finally {
      managerSending--
      managerSeq++
    }
    if (ok) { try { onSent({ bot_id: composer.MANAGER_ID }) } catch {} }
    return ok
  }

  // "New session": drop what the island shows and start the next send in a
  // new thread. The old thread is untouched (still in the app's lists).
  function resetManager () {
    replyStream.stop()
    stopReplyPoll()
    managerFresh = true
    managerConversation = null
    sent = null
    awaiting = false
    liveReply = null
    composeError = null
    pushComposer()
  }

  // Click on an island (or the shortcut): open into the composer there,
  // focused. One composer at a time: another island's closes.
  function openComposerOn (s, { keepNotice = false } = {}) {
    if (!s || !s.alive() || !view) return
    everySurface((o) => { if (o !== s && o.isComposing()) o.collapse() })
    activeKey = s.id
    // Opening the island is opening what it said: the Manager's message, and
    // the "New message" it was showing for another bot.
    const shown = view.mode === 'message' ? view.bot.id : null
    seenBotId = null
    s.beginComposing()
    // A fresh start unless a reply is still on its way.
    if (!awaiting) {
      sent = null
      liveReply = null
      composeError = null
    }
    // A notice is for the moment it was given.
    if (!keepNotice) notice = null
    pushComposer()
    loadManager()
    s.place()
    dismissMessage(composer.MANAGER_ID, shown)
  }

  // The shortcut: close the open composer, else open one on the display the
  // pointer is on.
  function toggleComposer () {
    const open = composingSurface()
    if (open) open.collapse()
    else openComposerOn(surfaceUnderCursor())
  }

  function stopReplyPoll () {
    clearInterval(replyTimer)
    replyTimer = null
  }

  function startReplyPoll ({ keepDeadline = false } = {}) {
    stopReplyPoll()
    if (!keepDeadline) replyDeadline = Date.now() + composer.REPLY_TIMEOUT_MS
    replyTimer = setInterval(pollReply, composer.REPLY_POLL_MS)
    replyTimer.unref?.()
  }

  // Waiting for the Manager's answer: refetch until it is there (or give up
  // after REPLY_TIMEOUT_MS). Landing while the island is closed, it says
  // "New message" instead.
  let polling = false
  async function pollReply () {
    if (!awaiting) return stopReplyPoll()
    if (Date.now() > replyDeadline) {
      awaiting = false
      composeError = 'timeout'
      stopReplyPoll()
      return pushComposer()
    }
    if (polling) return
    polling = true
    const next = await fetchManager()
    polling = false
    if (!next || !awaiting) return
    managerConversation = next
    if (composer.replyTo(sent, next)) {
      awaiting = false
      stopReplyPoll()
      if (!composingSurface()) {
        arrival = { botId: composer.MANAGER_ID, mood: store.get()?.manager?.mood }
        sync()
      }
    }
    pushComposer()
  }

  // The server takes a screenshot on a chat turn (widget.json says so).
  const screenshotsAvailable = () => {
    const kinds = store.get()?.chat_attachments
    return Boolean(screenShare && Array.isArray(kinds) && kinds.includes('screenshot'))
  }

  // The server takes files on a chat turn (widget.json lists 'file').
  const filesAvailable = () => {
    const kinds = store.get()?.chat_attachments
    return Boolean(Array.isArray(kinds) && kinds.includes('file'))
  }
  const fileLimits = () => limitsFrom(store.get()?.chat_attachment_limits)

  // Enter: the text, the staged files and the screenshot held for the
  // Manager when there is one. The text is only what was typed: the files go
  // up as files (multipart files[]), never as a path in the message. The
  // screenshot goes once the server has it; refused (413 / 422) it is dropped
  // and the text waits. Refused files stay in the tray with the server's
  // reason, to be removed or sent again.
  async function sendToManager (s, text) {
    const body = typeof text === 'string' ? text.trim() : ''
    const held = screenshotsAvailable() ? screenShare.peek(composer.MANAGER_ID) : null
    const attachment = held ? attachmentPayload(held) : null
    const files = filesAvailable() ? staged.uploads(composer.MANAGER_ID) : []
    if (!s.isComposing() || awaiting || pendingSend !== null || (!body && !attachment && !files.length)) return false
    composeError = null
    notice = null
    dismissed.delete(composer.MANAGER_ID)
    // Shown now, before the POST answers (it can take seconds).
    pendingSend = body || (files.length ? '' : 'Shared my screen')
    outgoing = files.length ? staged.view(composer.MANAGER_ID).files : null
    pushComposer()
    const input = { bot_id: composer.MANAGER_ID, body }
    const again = failedSend && failedSend.body === body && failedSend.fresh === managerFresh && !files.length
    const requestId = again ? failedSend.id : crypto.randomUUID()
    const options = { ...(attachment ? { attachment } : {}), ...(files.length ? { files } : {}), ...(managerFresh ? { newThread: true } : {}), requestId }
    const conversation = await Promise.resolve(feed?.sendMessage?.(input, options)).catch(() => null)
    pendingSend = null
    outgoing = null
    failedSend = null
    if (conversation && conversation.attachment_error) {
      if (files.length) {
        staged.refuse(composer.MANAGER_ID, [{ name: 'files', reason: conversation.attachment_message || 'The server didn’t take those files. Remove one and try again.' }])
      }
      if (attachment) {
        screenShare.discard(composer.MANAGER_ID)
        attachedShot = null
        if (!files.length) notice = actions.noticeFromRefusal(serverRefusal(conversation.attachment_error))
      }
      pushComposer()
      return false
    }
    if (!conversation || !Array.isArray(conversation.messages)) {
      failedSend = { body, fresh: managerFresh, id: requestId }
      composeError = 'send'
      pushComposer()
      return false
    }
    if (attachment) {
      screenShare.discard(composer.MANAGER_ID)
      attachedShot = null
    }
    staged.clear(composer.MANAGER_ID)
    managerFresh = false
    managerConversation = conversation
    sent = composer.sentIn(conversation, body || (files.length ? '' : 'Shared my screen'))
    liveReply = null
    awaiting = !composer.replyTo(sent, conversation)
    pushComposer()
    if (awaiting) {
      // Follow the reply as it is written; the poll is only the fallback
      // (an older server, over the stream ceiling, a dead connection).
      replyDeadline = Date.now() + composer.REPLY_TIMEOUT_MS
      if (!replyStream.start({ botId: composer.MANAGER_ID, conversationId: conversation.conversation_id })) startReplyPoll({ keepDeadline: true })
    }
    return true
  }

  // --- The actions menu --------------------------------------------------------

  // While a dialog, the explainer or the area overlay has the focus, the
  // island stays open (it would close on blur), and takes it back after.
  async function holding (s, run) {
    holdOpen++
    try {
      return await run()
    } finally {
      holdOpen--
      if (holdOpen === 0) s.refocus()
    }
  }

  async function screenshot (s, source, { sendNow = false } = {}) {
    if (!screenshotsAvailable()) {
      notice = { message: actions.NOTICES.no_screenshots }
      return pushComposer()
    }
    notice = null
    pushComposer()
    const result = await holding(s, () => screenShare.request({ reason: 'button', botId: composer.MANAGER_ID, source })).catch(() => null)
    if (!result || result.status !== 'ok') {
      notice = actions.noticeFromRefusal(result) || { message: 'Couldn’t capture your screen. Try again.' }
      return pushComposer()
    }
    attachedShot = { preview: result.preview, width: result.width, height: result.height, source: source === 'window' ? 'window' : 'display' }
    pushComposer()
    if (sendNow) await sendFromComposer(s, '')
  }

  // "Attach file": the files are read here and staged; what was picked from
  // where stays in main and is never sent. One over the limit is named in
  // the tray, not read.
  async function attachFile (s) {
    if (!filesAvailable()) {
      notice = { message: actions.NOTICES.no_files }
      return pushComposer()
    }
    const picked = await holding(s, () => pickFile()).catch(() => null)
    const paths = (Array.isArray(picked) ? picked : picked ? [picked] : []).filter((p) => typeof p === 'string').slice(0, 20)
    if (!paths.length) return
    const limits = fileLimits()
    const inputs = []
    for (const file of paths) {
      const name = path.basename(file)
      const info = await Promise.resolve(statFile(file)).catch(() => null)
      if (!info || !info.isFile) { inputs.push({ name, size: 1, data: null }); continue }
      if (info.size <= 0 || info.size > limits.maxFileBytes || staged.count(composer.MANAGER_ID) + inputs.filter((i) => i.data).length >= limits.maxFiles) {
        inputs.push({ name, size: info.size, data: null })
        continue
      }
      const data = await Promise.resolve(readFile(file)).catch(() => null)
      inputs.push({ name, size: info.size, data: data instanceof Uint8Array ? data : null })
    }
    staged.add(composer.MANAGER_ID, inputs, limits)
    notice = null
    pushComposer()
  }

  // Files dropped or pasted on the composer: [{ name, type, size, data }],
  // read by the page (a pasted picture has no file to read here).
  function stageFiles (s, input) {
    if (!s.isComposing() || !Array.isArray(input)) return false
    if (!filesAvailable()) {
      notice = { message: actions.NOTICES.no_files }
      pushComposer()
      return false
    }
    staged.add(composer.MANAGER_ID, input.slice(0, 20).filter((f) => f && typeof f === 'object'), fileLimits())
    notice = null
    pushComposer()
    return true
  }

  async function startRecording (s, kind) {
    if (!recorder) return
    notice = null
    savedRecording = null
    // Collapse to the pill: it carries the red dot and the timer.
    const started = await holding(s, () => recorder.start(kind)).catch(() => false)
    if (started && s.isComposing()) s.collapse()
  }

  async function runAction (s, id) {
    const action = actions.validAction(id)
    if (!action || !s.isComposing()) return false
    if (action === 'open-app') {
      s.collapse()
      openBot(composer.MANAGER_ID)
      return true
    }
    if (action in actions.SCREENSHOT_SOURCE) await screenshot(s, actions.SCREENSHOT_SOURCE[action], { sendNow: action === 'share' })
    else if (action === 'attach') await attachFile(s)
    else if (action === 'record') await startRecording(s, 'screen')
    else if (action === 'voice') await startRecording(s, 'voice')
    return true
  }

  // The recorder's news (main.js wires recorder.js to these).
  function setRecording (state) {
    recording = state && state.recording ? { kind: state.recording.kind, startedAt: state.recording.startedAt } : null
    sync()
  }

  function recordingSaved (saved) {
    savedRecording = saved && saved.path ? { kind: saved.kind, name: saved.name, path: saved.path, durationMs: saved.durationMs } : null
    notice = null
    const s = activeSurface()
    if (s && view) openComposerOn(s, { keepNotice: true })
    else pushComposer()
  }

  function recordingError (code, kind) {
    notice = { message: actions.NOTICES[code === 'permission' ? (kind === 'voice' ? 'voice_permission' : 'recording_permission') : code === 'busy' ? 'recording_busy' : 'recording_failed'], settings: code === 'permission' && platform === 'darwin' && kind !== 'voice' }
    const s = activeSurface()
    if (s && view) openComposerOn(s, { keepNotice: true })
  }

  // The global shortcut (prefs.islandShortcut, a fixed list): registered
  // while the island is shown; a combination another app holds is reported
  // (the tray says so) rather than retried.
  function applyShortcut () {
    if (!globalShortcut) return
    const p = prefs.get()
    const accelerator = p.showIsland ? composer.shortcutFor(p.islandShortcut).accelerator : null
    if (accelerator === registeredShortcut && !shortcutTaken) return
    if (registeredShortcut) {
      try { globalShortcut.unregister(registeredShortcut) } catch {}
      registeredShortcut = null
    }
    shortcutTaken = false
    if (!accelerator) return
    let ok = false
    try { ok = globalShortcut.register(accelerator, toggleComposer) } catch { ok = false }
    if (ok) registeredShortcut = accelerator
    else shortcutTaken = true
  }


  // Shown whenever the pref is on: the bot that needs the user, or the idle
  // pill, on every display. (It used to show only while a bot had something
  // to say, and only while the dock's server-side "enabled" flag was on, so
  // with a quiet team — or the dock turned off — "Show Island" did nothing
  // visible at all.)
  function sync () {
    const state = withDismissals(pruneDismissals(store.get()), dismissed)
    if (awaiting && replyTimer) pollReply()
    recency = trackRecency(recency, state, { openBotId })
    const options = { signedIn: typeof feed?.isSignedIn === 'function' ? feed.isSignedIn() : null, openBotId, recency }
    const managerId = state?.manager?.id || null
    const next = prefs.get().showIsland
      ? withAlwaysAllow(withActiveRow(withRecording(withScreenIndicator(withArrival(islandView(state, options), arrivalFor(state), state), capturing), recording), activeBots(state, options)), managerConversation, managerId)
      : null
    // A Manager proposal the island hasn't seen in the Manager's
    // conversation yet: read it once, so "Always allow" can show.
    const probe = next?.pending?.kind === 'approval' && next.bot.id === managerId ? String(next.pending.id) : null
    if (probe && String(managerConversation?.pending?.id ?? '') !== probe && allowProbe !== probe) {
      allowProbe = probe
      loadManager().then(() => sync()).catch(() => {})
    }
    const pendingChanged = JSON.stringify(next?.pending) !== JSON.stringify(view?.pending) || next?.bot.id !== view?.bot.id || next?.mode !== view?.mode
    view = next
    reconcile()
    everySurface((s) => s.applyView(pendingChanged))
  }

  // One island per connected display: a new display gets one, a display that
  // went takes its island with it (its saved place stays for when it returns).
  function reconcile () {
    const displays = screen.getAllDisplays()
    const ids = new Set(displays.map((d) => d.id))
    for (const [id, s] of [...surfaces]) {
      if (!ids.has(id)) {
        s.destroy()
        surfaces.delete(id)
      }
    }
    if (!view) return
    for (const d of displays) if (!surfaces.has(d.id)) surfaces.set(d.id, createSurface(d.id))
  }

  // A display added, removed, rescaled, rotated, or its menu bar / taskbar
  // moved: an island for each display there now, each placed now (re-homed to
  // the same edge if its display went, kept inside the work area if it
  // shrank), and again once the OS has finished moving windows between
  // displays (the main window may land elsewhere).
  const onDisplays = () => {
    reconcile()
    everySurface((s) => { if (!s.alive()) s.applyView(false) })
    everySurface((s) => s.place())
    clearTimeout(settleTimer)
    settleTimer = setTimeout(() => {
      reconcile()
      everySurface((s) => s.place())
    }, DISPLAY_SETTLE_MS)
  }
  screen.on('display-metrics-changed', onDisplays)
  screen.on('display-added', onDisplays)
  screen.on('display-removed', onDisplays)
  const offStore = store.onChange(sync)
  const offPrefs = prefs.onChange(() => {
    applyShortcut()
    sync()
  })
  applyShortcut()

  function registerIpc (ipcMain) {
    // Every message names the island it came from (the sender's own window,
    // loading our page); anything else is dropped.
    const on = (channel, fn) => ipcMain.on(channel, (event, ...args) => {
      const s = surfaceOf(event)
      if (s) fn(s, ...args)
    })
    const handle = (channel, fn) => ipcMain.handle(channel, async (event, ...args) => {
      const s = surfaceOf(event)
      return s ? fn(s, ...args) : false
    })

    on('cma-island:ready', (s) => s.ready())
    on('cma-island:height', (s, value) => s.setHeight(value))
    on('cma-island:hit-rects', (s, input) => s.setRects(input))
    on('cma-island:hover', (s, inside) => s.hover(inside))

    // The grabber's hover (haptics): only that element, only enter / leave.
    on('cma-island:haptic', (_s, input) => {
      if (!input || typeof input !== 'object' || input.element !== 'grabber') return
      if (input.kind === 'hover') haptics?.play('hover', 'grabber')
      else if (input.kind === 'leave') haptics?.leave('grabber')
    })

    on('cma-island:drag', (s, input) => {
      const d = placement.validDrag(input)
      if (d) s.dragPhase(d)
    })
    on('cma-island:move', (s, input) => s.keyboardMove(input))

    // A click on the bar: the Manager composer, on this display.
    on('cma-island:compose', (s) => openComposerOn(s))

    // Enter in the composer: to the Manager (true when the server took it).
    handle('cma-island:send', (s, text) => sendFromComposer(s, text))

    // "New session" under the chat: the next send starts a new Manager thread.
    on('cma-island:reset', (s) => { if (s.isComposing()) resetManager() })

    // The actions menu: one of a fixed list (island-actions.js).
    handle('cma-island:action', (s, id) => runAction(s, id))

    // Files dropped or pasted on the composer (the page read them).
    handle('cma-island:stage-files', (s, input) => stageFiles(s, input))

    // A message's attachment (our own signed URL only), a link in a reply
    // (http(s) or mailto only: chat-markdown.js already kept only those),
    // and Copy on a code block or table.
    on('cma-island:open-attachment', (_s, url) => { if (typeof url === 'string' && isAppAssetUrl(url)) openLink(url) })
    on('cma-island:open-link', (_s, url) => { if (typeof url === 'string' && /^(https?:\/\/|mailto:)/i.test(url) && url.length < 4096) openLink(url) })
    // A link's preview card (link-previews.js): main asks our server
    // (link-preview-fetch.js); the page gets { status, data } or null.
    handle('cma-island:link-preview', async (_s, url) => {
      if (typeof url !== 'string' || url.length > 2048 || !/^https?:\/\//i.test(url)) return null
      return fetchLinkPreview(url).catch(() => null)
    })
    // The composer's "/" menu lists (composer-menu.js): plain strings only.
    handle('cma-island:composer-menu', () => fetchComposerMenu().catch(() => null))
    on('cma-island:copy', (_s, text) => { if (typeof text === 'string') copyText(text.slice(0, 200_000)) })

    // The pill's click while recording: stop.
    on('cma-island:stop-recording', () => { if (recorder && recording) recorder.stop() })

    // The composer's chips: remove one, or show the file / recording in
    // Finder. Main holds the paths; the page only names which.
    on('cma-island:attachment', (_s, input) => {
      if (!input || typeof input !== 'object') return
      const what = input.what
      if (input.op === 'remove') {
        if (what === 'screenshot') { screenShare?.discard(composer.MANAGER_ID); attachedShot = null }
        else if (typeof what === 'string' && what.startsWith('file:')) staged.remove(composer.MANAGER_ID, what.slice(5))
        else if (what === 'saved') savedRecording = null
        else if (what === 'notice') notice = null
        else return
        return pushComposer()
      }
      if (input.op === 'reveal') {
        if (what === 'saved' && savedRecording) showInFolder(savedRecording.path)
        return
      }
      // A notice's buttons: the share-screen switch on, or the fixed
      // Screen Recording pane.
      if (input.op === 'turn-on') {
        prefs.set({ shareScreen: true })
        notice = null
        return pushComposer()
      }
      if (input.op === 'settings') openScreenSettings()
    })

    on('cma-island:activate', (s) => s.activate())
    on('cma-island:collapse', (s) => s.collapse())

    // The idle pill's click: bring the app forward.
    on('cma-island:open-app', (s) => {
      clearArrival()
      s.collapse()
      openApp()
    })

    on('cma-island:open-in-app', (s, botId) => {
      const id = validId(botId)
      if (!id) return
      if (arrival?.botId === id) clearArrival()
      s.collapse()
      // The Manager: the thread the island's composer talks in, with its
      // history (the conversation's url, /manager/threads/:id), so what was
      // just asked here carries on there. Before the conversation has loaded,
      // the Manager's own page.
      openBot(id, id === composer.MANAGER_ID ? managerThreadUrl() : null)
    })

    // A reply's action card (chat-actions.js). The page sends only the id;
    // the url is the one main validated in the Manager's conversation. Ours
    // opens in the app window, anything else in the browser.
    on('cma-island:open-action', (s, actionId) => {
      const action = actionIn(managerConversation, actionId)
      if (!action) return
      if (action.app) {
        s.collapse()
        openBot(composer.MANAGER_ID, action.url)
      } else {
        openLink(action.url)
      }
    })

    // A reply's notice button ("Sign in again", docs/desktop-widget.md). The
    // page sends only the message id; the notice (its device, CLI and login)
    // is the one main validated. Main signs the CLI in on this computer, or
    // has the server start it on the other one and opens its sign-in page.
    //
    // The recovery card (provider-notice.js) sends an action id too; main
    // runs it with what it validated: the shell's sign-in, a page of ours in
    // the app window, a billing page in the browser, or the server's
    // provider action, then refreshes the thread. Answers { ok, error? }.
    // Without main's runner (an older main, the tests), one built here from
    // the same parts: the shell's sign-in, the feed, the app window.
    const runNotice = noticeActions || createNoticeActions({
      runtimeSignIn,
      providerAction: (id, body) => feed?.providerAction?.(id, body),
      openInApp: (url) => openBot(composer.MANAGER_ID, url),
      openLink,
      conversationFrom,
    })
    handle('cma-island:notice-action', async (s, messageId, actionId) => {
      const notice = noticeIn(managerConversation, typeof messageId === 'string' ? messageId : null)
      if (!notice || (notice.kind !== 'provider_failure' && !notice.action)) return { ok: false, error: 'That isn’t there any more.' }
      const result = await runNotice({ botId: composer.MANAGER_ID, messageId, notice, actionId: typeof actionId === 'string' ? actionId : null }).catch(() => null)
      if (result?.conversation && !managerFresh) {
        managerConversation = result.conversation
        pushComposer()
      } else if (result?.ok && notice.kind === 'provider_failure') {
        loadManager().catch(() => {})
      }
      if (result?.opened) s.collapse()
      return result ? { ok: result.ok !== false, ...(result.error ? { error: result.error } : {}) } : { ok: false, error: 'That didn’t work. Try again.' }
    })

    // A voice memo's audio in the Manager's thread (voice-memo-view.js):
    // the page sends the message id; main fetches the url it validated
    // (voice-memo-audio.js) and answers { bytes, type }, or null.
    handle('cma-island:voice-memo', async (_s, messageId) => {
      const url = voiceMemoUrlIn(managerConversation, typeof messageId === 'string' ? messageId : null)
      return url ? fetchAudio(url).catch(() => null) : null
    })

    // Resume interrupted work in the Manager's thread (chat-interrupted.js).
    // The page sends only the piece's id; the path is the one main
    // validated in the Manager's conversation. Answers { ok } or
    // { ok: false, error } with the server's sentence; the composer gets
    // the fresh thread either way it comes back.
    handle('cma-island:resume', async (_s, pieceId) => {
      const piece = interruptedIn(managerConversation, typeof pieceId === 'string' ? pieceId : null)
      if (!piece) return { ok: false, error: 'That isn’t waiting to be resumed any more.' }
      const result = await feed?.resumePiece?.(composer.MANAGER_ID, piece.path)?.catch(() => null)
      if (result?.conversation && !managerFresh) {
        managerConversation = result.conversation
        pushComposer()
      }
      if (!result) return { ok: false, error: 'Couldn’t resume that. Try again, or open in app.' }
      return result.error ? { ok: false, error: result.error } : { ok: true }
    })

    // Grok parity P6. "Stop reply" (the square in Send's place, or Esc in
    // the field): only the reply being written; the running work goes on.
    // Answers true when the server took it. The live line settles as it is.
    handle('cma-island:stop-reply', async () => {
      if (!awaiting && !(liveReply && liveReply.streaming === true)) return false
      const result = await feed?.stopReply?.(composer.MANAGER_ID, { conversationId: managerConversation?.conversation_id })?.catch(() => null)
      if (!result || result.error) return false
      replyStream.stop()
      stopReplyPoll()
      awaiting = false
      if (liveReply && liveReply.streaming === true) liveReply = { ...liveReply, streaming: false }
      if (result.conversation && !managerFresh) managerConversation = result.conversation
      pushComposer()
      return true
    })
    // "Stop all work": each running item main was told is stoppable, one at
    // a time (the page sends no ids). Answers { ok, stopped }.
    handle('cma-island:stop-all', async () => {
      const items = composer.stoppableWork(managerConversation)
      let stopped = 0
      for (const item of items) {
        const result = await feed?.stopWork?.(composer.MANAGER_ID, item.id, { conversationId: managerConversation?.conversation_id })?.catch(() => null)
        if (result && !result.error) stopped++
        if (result?.conversation && !managerFresh) managerConversation = result.conversation
      }
      pushComposer()
      return { ok: stopped === items.length, stopped }
    })

    // A row in the composer's Tasks list. The page sends only the id; the
    // url is the validated state's, never the renderer's.
    on('cma-island:open-task', (s, taskId) => {
      const task = typeof taskId === 'string' ? runningTasks(store.get()).find((t) => t.id === taskId) : null
      if (!task) return
      s.collapse()
      if (task.url) openBot(task.bot_id || composer.MANAGER_ID, task.url)
      else openApp()
    })

    // Replies: true when the server took it (the island then closes and the
    // fresh widget state decides what it shows next).
    const reply = (run) => async (s, input) => {
      const conversation = await run(input).catch(() => null)
      if (!conversation) return false
      s.collapse()
      return true
    }
    handle('cma-island:answer', reply((input) => feed.answer(input)))
    handle('cma-island:decide', reply((input) => feed.decide(input)))
  }

  function clearArrival () {
    if (!arrival) return
    arrival = null
    sync()
  }

  const botIn = (state, id) => (id === composer.MANAGER_ID ? state?.manager : (state?.seats || []).find((seat) => seat.bot_id === id))

  // The user opened these bots' messages: no "New message" for them until
  // the next one (withDismissals).
  function dismissMessage (...ids) {
    const state = store.get()
    for (const id of ids) {
      if (!id) continue
      const bot = botIn(state, id)
      if (bot && bot.mood === 'responded') dismissed.set(id, messageKey(id === composer.MANAGER_ID ? state.manager : bot))
      if (arrival?.botId === id) arrival = null
    }
    sync()
  }

  // A dismissal lasts while that message is the bot's news: it moved on (not
  // responded) or answered again (a new key), and it is forgotten.
  function pruneDismissals (state) {
    for (const [id, key] of [...dismissed]) {
      const bot = botIn(state, id)
      if (!bot || bot.mood !== 'responded' || messageKey(id === composer.MANAGER_ID ? state.manager : bot) !== key) dismissed.delete(id)
    }
    return state
  }

  return {
    sync,
    registerIpc,
    isVisible: () => aliveSurfaces().some((s) => s.window().isVisible()),
    // The island the user is on (the composer's, else the last one it was
    // opened on, else the main window's display), for a dialog's parent...
    window: () => activeSurface()?.window() || null,
    // ...and every island window, to keep out of a screenshot.
    windows: () => aliveSurfaces().map((s) => s.window()),
    setCapturing (on) {
      if (capturing === Boolean(on)) return
      capturing = Boolean(on)
      sync()
    },
    // The widget's "response arrived" event ({ bot_id }): main.js wires it
    // here once the dock emits it.
    responseArrived (input) {
      const id = validId(input?.bot_id)
      if (!id) return
      const state = store.get()
      const bot = id === 'manager' ? state?.manager : (state?.seats || []).find((s) => s.bot_id === id)
      if (!bot) return
      dismissed.delete(id)
      arrival = { botId: id, mood: bot.mood }
      sync()
    },
    openComposer: (options) => openComposerOn(activeSurface() || surfaceUnderCursor(), options),
    // The widget's open chat (widget-window.js onOpenChange), or null.
    setOpenBot (id) {
      const next = validId(id) || null
      if (next === openBotId) return
      openBotId = next
      // The dock's chat for a bot is its message opened, here too.
      if (next) dismissMessage(next)
      else sync()
    },
    // Any cable ping, or a send from the dock: refetch the open composer's
    // Manager thread.
    refreshComposer: (ping) => refreshComposer(ping),
    setAmbient (state) {
      ambient = validAmbient(state)
      if (ambient) everySurface((s) => s.send('cma-island:ambient', ambient))
    },
    setRecording,
    recordingSaved,
    recordingError,
    shortcutUnavailable: () => shortcutTaken,
    destroy () {
      stopReplyPoll()
      clearTimeout(refreshTimer)
      replyStream.stop()
      if (registeredShortcut && globalShortcut) {
        try { globalShortcut.unregister(registeredShortcut) } catch {}
        registeredShortcut = null
      }
      clearTimeout(settleTimer)
      offStore()
      offPrefs()
      screen.removeListener('display-metrics-changed', onDisplays)
      screen.removeListener('display-added', onDisplays)
      screen.removeListener('display-removed', onDisplays)
      everySurface((s) => s.destroy())
      surfaces.clear()
    },
  }
}

module.exports = {
  withAlwaysAllow,
  ISLAND_WIDTH,
  COMPACT_HEIGHT,
  MAX_HEIGHT,
  PARTITION,
  HTML_URL,
  islandWindowOptions,
  STRAY_KEY_MS,
  islandPlace,
  MAX_MISSED_MOVES,
  islandChip,
  runningView,
  runningLabel,
  workingFace,
  islandMode,
  MODES,
  previews,
  withArrival,
  withDismissals,
  withActiveRow,
  OPEN_CHIP,
  withRecording,
  HOVER_PREVIEW_MS,
  HOVER_LEAVE_MS,
  CLOSE_TRIM_MS,
  MANAGER_REFRESH_MS,
  islandBot,
  islandView,
  withScreenIndicator,
  SCREEN_CHIP,
  islandIdleView,
  islandDisplay,
  ISLAND_MENU_ID,
  islandMenuItem,
  syncIslandMenuItem,
  createIslandController,
}
