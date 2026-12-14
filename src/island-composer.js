'use strict'

// The island's Manager composer: click the island (or press the global
// shortcut) and it opens into the Manager — its avatar and name, the
// session's recent messages (both sides, scrolled inside the island), a
// small "Open session · New session" row, and a composer — and Enter sends to
// the Manager over the widget's
// own chat route (POST /desktop/widget/bots/manager/messages, the same
// session-cookie wrapper the dock's quick chat uses; widget-chat.js). The
// reply streams in place as the server writes it (reply-stream.js: SSE on
// GET …/manager/stream, polling only as the fallback); "Open in app" carries
// on there.
//
// Pure, so it is unit-tested without Electron (test/island-composer.test.js):
// the shortcut choices, the lines shown, and how a reply is recognised.

const directives = require('./chat-directives')
const { rendererActions } = require('./chat-actions')
const { rendererVoiceMemo } = require('./voice-memo-view')
const { rendererInterrupted } = require('./chat-interrupted')
const { rendererNotice } = require('./widget-chat')

const MANAGER_ID = 'manager'
// How much of the session the island fetches and shows: its newest HISTORY
// messages, oldest first. Older ones are a click away ("Open session").
// 30 × MAX_REPLY stays under the feed's 512 KB response ceiling.
const HISTORY = 30
// Every message is shown whole, in a scrolling area (island.css
// .compose-lines); this only guards the IPC payload against a runaway one.
const MAX_REPLY = 12000
const REPLY_POLL_MS = 1500 // while a reply is awaited (and on every cable ping)
const REPLY_TIMEOUT_MS = 120_000 // then stop polling; "Open in app" still works

// The global shortcut, from a fixed list — never an accelerator string from
// anywhere else. Electron accelerators; labels in each platform's words.
const SHORTCUTS = Object.freeze([
  Object.freeze({ id: 'ctrl-alt-space', accelerator: 'Control+Alt+Space', mac: '⌃⌥Space', other: 'Ctrl+Alt+Space' }),
  Object.freeze({ id: 'ctrl-alt-m', accelerator: 'Control+Alt+M', mac: '⌃⌥M', other: 'Ctrl+Alt+M' }),
  Object.freeze({ id: 'cmd-shift-space', accelerator: 'CommandOrControl+Shift+Space', mac: '⌘⇧Space', other: 'Ctrl+Shift+Space' }),
  Object.freeze({ id: 'off', accelerator: null, mac: 'Off', other: 'Off' }),
])
const DEFAULT_SHORTCUT = 'ctrl-alt-space'

const validShortcut = (id) => (SHORTCUTS.some((s) => s.id === id) ? id : DEFAULT_SHORTCUT)
const shortcutFor = (id) => SHORTCUTS.find((s) => s.id === validShortcut(id))
const shortcutLabel = (id, platform = process.platform) => shortcutFor(id)[platform === 'darwin' ? 'mac' : 'other']

// The tray's "Island Shortcut" submenu: one radio item per choice.
function shortcutMenuItems (current, { platform = process.platform, unavailable = false } = {}, setShortcut = () => {}) {
  const id = validShortcut(current)
  return SHORTCUTS.map((s) => ({
    id: `island-shortcut-${s.id}`,
    label: s.id === id && unavailable && s.accelerator ? `${shortcutLabel(s.id, platform)} (in use by another app)` : shortcutLabel(s.id, platform),
    type: 'radio',
    checked: s.id === id,
    click: () => setShortcut(s.id),
  }))
}

const oneLine = (text) => String(text || '').replace(/\s+/g, ' ').trim()
const clip = (text, max = MAX_REPLY) => (text.length <= max ? text : `${text.slice(0, max - 1)}…`)
// A message's attachments (widget-chat.js validated them: names, sizes and
// our own URLs only), kept on the line when it has any.
const withAttachments = (line, m) => withActions(Array.isArray(m && m.attachments) && m.attachments.length ? { ...line, attachments: m.attachments } : line, m)
// A reply's action cards (chat-actions.js), without their urls: the page
// sends back an id and main opens the url it validated.
// And its notice (widget-chat.js rendererNotice), keyed by the message.
const withActions = (line, m) => {
  let out = Array.isArray(m && m.actions) && m.actions.length ? { ...line, actions: rendererActions(m.actions) } : line
  if (m && m.notice) out = { ...out, notice: rendererNotice(m) }
  // A voice memo (voice-memo-view.js): its state and words, never the url.
  if (m && m.voice_memo) out = { ...out, id: out.id || m.id, voice_memo: rendererVoiceMemo(m.voice_memo) }
  return out
}
const messagesOf = (conversation) => (Array.isArray(conversation?.messages) ? conversation.messages : [])

// Where the sent message sits in the conversation: by id, failing that the
// last user message whose text matches. -1 while the server hasn't got it.
function sentIndex (sent, messages) {
  if (!sent) return -1
  let at = sent.id ? messages.findIndex((m) => m && m.id === sent.id) : -1
  if (at < 0 && sent.body) {
    const body = oneLine(sent.body)
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i]?.role === 'user' && oneLine(messages[i].body) === body) { at = i; break }
    }
  }
  return at
}

// The session as the island shows it: the user's messages and the Manager's,
// oldest first, whole (line breaks kept), the newest HISTORY of them. While
// something has been sent, only what came before it — the sent message and
// its reply are drawn on their own, so a streaming reply grows in place.
function sessionMessages (conversation, sent = null, n = HISTORY) {
  const messages = messagesOf(conversation)
  const at = sentIndex(sent, messages)
  const before = sent && at >= 0 ? messages.slice(0, at) : messages
  return before
    .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.body === 'string')
    .map((m) => withAttachments({ id: m.id, role: m.role, body: clip(m.body.trim()) }, m))
    .filter((m) => m.body || m.attachments || m.actions)
    .slice(-n)
}

// The Manager's reply to what the user sent: the first assistant message
// after the sent one. Null while it hasn't come.
function replyTo (sent, conversation) {
  const messages = messagesOf(conversation)
  if (!sent) return null
  const at = sentIndex(sent, messages)
  if (at < 0) return null
  const reply = messages.slice(at + 1).find((m) => m && m.role === 'assistant' && (m.body || m.attachments || m.actions))
  return reply ? withAttachments({ id: reply.id, body: clip(String(reply.body || '').trim(), MAX_REPLY) }, reply) : null
}

// The message the user just sent, as the conversation the server answered
// with shows it: the last user message with that text.
function sentIn (conversation, body) {
  const messages = messagesOf(conversation)
  const text = oneLine(body)
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]
    if (m?.role === 'user' && oneLine(m.body) === text) return withAttachments({ id: m.id, body: String(m.body).trim() }, m)
  }
  return { id: null, body: String(body || '').trim() }
}

// The session went on somewhere else (the dock, the app) after what the island
// sent: a user message follows it. The sent message and its reply are then
// just history.
function movedOn (sent, conversation) {
  const messages = messagesOf(conversation)
  const at = sentIndex(sent, messages)
  return at >= 0 && messages.slice(at + 1).some((m) => m && m.role === 'user')
}

// A message sent from somewhere else that the Manager has not answered yet:
// the conversation's last message, a user's, and not one `previous` had.
// { id, body }, for the island to follow its reply as its own; else null.
function sentElsewhere (previous, conversation) {
  const last = messagesOf(conversation).at(-1)
  if (!previous || !last || last.role !== 'user' || !last.id || typeof last.body !== 'string' || !last.body.trim()) return null
  if (messagesOf(previous).some((m) => m && m.id === last.id)) return null
  return { id: last.id, body: last.body.trim() }
}

// The reply as it streams in (reply-stream.js): { id, body, streaming }. While
// there is one it IS the reply — the same id the whole way, so the page keeps
// one line and grows it, and the refetched conversation (whose id for the same
// reply may differ) never swaps it for a second reveal.
// Its action tags (<open_chat … />) are taken out as it streams, and one cut
// off at the end is held back until it is whole (chat-directives.js).
function liveReply (live) {
  if (!live || typeof live.body !== 'string' || !live.body) return null
  const streaming = live.streaming === true
  const body = directives.strip(live.body, { streaming })
  if (!body) return null
  return { id: String(live.id || 'live'), body: clip(body, MAX_REPLY), streaming }
}

// The reply line: the streamed one while there is one. Once it has settled,
// it takes the action cards the conversation has for that reply (by id, or
// the reply to what was sent: the streamed id may differ).
function replyLine (sent, conversation, live) {
  const settled = replyTo(sent, conversation)
  const streamed = liveReply(live)
  if (!streamed) return settled
  if (streamed.streaming) return streamed
  const same = messagesOf(conversation).find((m) => m && m.id === streamed.id && m.role === 'assistant')
  const actions = same && Array.isArray(same.actions) && same.actions.length ? rendererActions(same.actions) : settled && settled.actions
  const notice = same && same.notice ? rendererNotice(same) : settled && settled.notice
  let out = streamed
  if (actions && actions.length) out = { ...out, actions }
  if (notice) out = { ...out, notice }
  return out
}

// What the renderer is sent about the composer.
//   history  — the session so far ({ id, role, body }, oldest first; before
//              the sent message, when there is one)
//   sent     — what the user sent, while it is in flight or answered
//   awaiting — a reply is on its way
//   reply    — the Manager's reply, once it lands ({ id, body, streaming }:
//              streaming while it is still being written)
//   error    — 'send' (it didn't go) | 'timeout' (no reply yet; open the app)
//   fresh    — "New session" was pressed: the next send starts a new thread
//   working  — the turn in flight, when the server says ({ steps, model },
//              text already capped by widget-chat.js); shown under the dots
// The running_work items with their own Stop (widget-chat.js keeps the flag).
function stoppableWork (conversation) {
  const list = conversation && Array.isArray(conversation.running_work) ? conversation.running_work : []
  return list.filter((w) => w && w.stoppable === true && typeof w.id === 'string')
}
const stoppableCount = (conversation) => stoppableWork(conversation).length

function composerView ({ manager, conversation, sent = null, awaiting = false, error = null, live = null, fresh = false }) {
  return {
    manager: manager || { id: MANAGER_ID, name: 'Manager', avatar_url: null, avatar_color: null, avatar_shape: 'rounded' },
    history: fresh ? [] : sessionMessages(conversation, sent),
    sent: sent ? withAttachments({ body: clip(String(sent.body || '').trim()) }, sent) : null,
    awaiting: Boolean(awaiting),
    reply: sent ? replyLine(sent, conversation, live) : null,
    error: ['send', 'timeout'].includes(error) ? error : null,
    fresh: Boolean(fresh),
    ...(conversation && conversation.working ? { working: conversation.working } : {}),
    // Grok parity P6: how many running items "Stop all work" would stop
    // (the ids stay in main).
    ...(!fresh && stoppableCount(conversation) ? { stoppable: stoppableCount(conversation) } : {}),
    // Handed-off work that stopped before it finished, with Resume (the
    // page gets the ids and words; main keeps the paths).
    ...(!fresh && conversation && Array.isArray(conversation.interrupted) && conversation.interrupted.length ? { interrupted: rendererInterrupted(conversation.interrupted) } : {}),
  }
}

module.exports = {
  MANAGER_ID,
  HISTORY,
  MAX_REPLY,
  REPLY_POLL_MS,
  REPLY_TIMEOUT_MS,
  SHORTCUTS,
  DEFAULT_SHORTCUT,
  validShortcut,
  shortcutFor,
  shortcutLabel,
  shortcutMenuItems,
  sessionMessages,
  replyTo,
  sentIn,
  movedOn,
  sentElsewhere,
  composerView,
  stoppableWork,
}
