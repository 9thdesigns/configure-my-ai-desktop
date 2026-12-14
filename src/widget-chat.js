'use strict'

// The dock's quick-chat popover: the focused bot's last messages, its pending
// question or approval, and the replies the user sends from the widget. Pure,
// so it is unit-testable without Electron (test/widget-chat.test.js).
//
// Session-cookie wrappers under /desktop/widget (docs/desktop-widget.md,
// "Conversations", in the Rails app); :id is a bot UUID or 'manager'. Main
// calls them with the default session (X-CMA-Desktop: 1); only the
// validated conversation below reaches the widget renderer.
//
//   GET  /desktop/widget/bots/:id/messages?limit=20[&conversation_id=…]
//   POST /desktop/widget/bots/:id/messages   { body, attachments?, conversation_id? }
//        (or multipart, with the staged files as files[] — 5 per message,
//         20 MB each, as widget.json's chat_attachment_limits says)
//   POST /desktop/widget/bots/:id/answer     { pending_id?, option_ids, text, conversation_id? } | { pending_id?, skip: true, … }
//   POST /desktop/widget/bots/:id/approval   { pending_id?, decision, conversation_id? }
//
// Without conversation_id they use the bot's waiting-or-latest
// conversation (the manager: its latest thread); with it (a row of the
// recents card, widget-threads.js) that conversation is read, sent to and
// settled in. An older server ignores it: the conversation it answers with
// then reports another session_id / thread_id (conversation_id below), and
// main opens the row in the app instead.
//
// Each answers with the conversation (refusals are 422 with it attached):
//   { bot_id, status, url, session_id | thread_id,
//     messages: [{ id, role, body, created_at }],
//     pending: { id, kind: 'question' | 'approval', prompt, detail,
//                options: [{ id, label }], allow_other, multiple,
//                questions_count,
//                always_allow?, always_allow_label? } | null,
//                (a Manager proposal a rule may cover: "Always allow" saves
//                the rule and confirms — decision 'always_allow' below.
//                Absent from an older server, and then never offered.)
//     running_work?: [{ id, kind, title, … }],   (a manager thread's may be
//                                                 at thread.running_work)
//     outcome?: 'responded',   (a send answered beside the running work:
//                                an assistant message follows)
//     working?: { label, started_at, model,
//                 steps: [{ label, state: 'done' | 'active' }] } | null }
//                               (while a turn is in flight: the live line,
//                                its steps oldest first and the model it
//                                runs on; absent from an older server, null
//                                when nothing runs)
//
// The manager asks in replies, never with question cards, so it can't be
// answered through /answer (422 not_a_question); its proposals are
// approvals, which can.

const { validId, cleanText, validAppUrl, validOptions, botById, stateLabel } = require('./widget-state')
const { isAppAssetUrl, isAppUrl } = require('./url-policy')
const { baseName, mimeFor, isImage } = require('./chat-attachments')
const directives = require('./chat-directives')
const chatActions = require('./chat-actions')
const voiceMemo = require('./voice-memo-view')
const providerNotice = require('./provider-notice')
const chatInterrupted = require('./chat-interrupted')

const MESSAGE_LIMIT = 20
// The server's ceiling for ?limit= (Desktop::WidgetConversation::MAX_LIMIT).
const MAX_MESSAGE_LIMIT = 50
// A message is kept whole up to this (the island shows replies whole, up to
// island-composer.js MAX_REPLY); beyond it, a runaway, it is cut.
const MAX_BODY = 12000
const MAX_PROMPT = 1000
const MAX_OPTIONS = 8
const MAX_COMPOSE = 10_000
const ROLES = Object.freeze(['user', 'assistant', 'system'])
const PENDING_KINDS = Object.freeze(['question', 'approval'])
const DECISIONS = Object.freeze(['approve', 'decline', 'always_allow'])
// The button's words ("Always allow for Research bot"), cut to this.
const MAX_ALLOW_LABEL = 60
const MAX_RUNNING = 20
// The server's request id format (OptimisticSend::FORMAT).
const REQUEST_ID = /^[A-Za-z0-9-]{8,64}$/
const MAX_WORK_TITLE = 80
// The turn in flight (`working`): its live line and its newest MAX_STEPS
// steps, each cut to MAX_STEP_LABEL, and the model's name to MAX_MODEL. chat-format.js
// workingView caps the same again in the renderers.
const MAX_STEPS = 8
const MAX_STEP_LABEL = 120
const MAX_MODEL = 60
// A step's state as the renderers know it; the server's words for the same
// map onto these, and anything else is a step done (the server's contract).
const STEP_STATES = Object.freeze({
  done: 'done', complete: 'done', completed: 'done', finished: 'done', succeeded: 'done',
  active: 'active', running: 'active', in_progress: 'active', current: 'active', started: 'active',
  pending: 'pending', queued: 'pending', waiting: 'pending',
})
const ATTACHMENT_TIMEOUT_MS = 60_000
// Up to five files of 20 MB each.
const UPLOAD_TIMEOUT_MS = 300_000
// Must match SCREENSHOT_ONLY_BODY in widget-view.js (the optimistic bubble).
const SCREENSHOT_ONLY_BODY = 'Shared my screen'

function botPath (botId, leaf) {
  const id = validId(botId)
  return id ? `/desktop/widget/bots/${encodeURIComponent(id)}/${leaf}` : null
}

function messagesPath (botId, conversationId = null, limit = MESSAGE_LIMIT) {
  const path = botPath(botId, 'messages')
  if (!path) return null
  const pinned = validId(conversationId)
  const n = Number.isInteger(limit) ? Math.min(Math.max(limit, 1), MAX_MESSAGE_LIMIT) : MESSAGE_LIMIT
  return `${path}?limit=${n}${pinned ? `&conversation_id=${encodeURIComponent(pinned)}` : ''}`
}

// A write's body, pinned to a conversation when there is one.
function pinTo (body, conversationId) {
  const pinned = validId(conversationId)
  return pinned ? { ...body, conversation_id: pinned } : body
}

// Message bodies keep their line breaks (it is a chat), but lose other control
// characters, and are capped. The renderer sets them as text, never HTML.
function cleanBody (value, max) {
  if (typeof value !== 'string') return ''
  // eslint-disable-next-line no-control-regex
  const text = value.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').trim()
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`
}

const stripTags = (value) => (typeof value === 'string' ? directives.strip(value) : value)

function validTime (value) {
  if (typeof value !== 'string' || value.length > 40) return null
  const t = Date.parse(value)
  return Number.isFinite(t) ? new Date(t).toISOString() : null
}

// A message's attachments: the screenshot a user shared ('screenshot'), a
// picture ('image') or any other file ('file'). Kind, type, the file's name
// (never a path), size, dimensions, and a url only when it is on our own
// origin. Nothing else is kept.
const ATTACHMENT_KINDS = Object.freeze(['screenshot', 'image', 'file'])
const MAX_ATTACHMENTS = 10
function validAttachments (input) {
  if (!Array.isArray(input)) return []
  return input.slice(0, MAX_ATTACHMENTS).filter((a) => a && typeof a === 'object' && ATTACHMENT_KINDS.includes(a.kind)).map((a) => {
    const screenshot = a.kind === 'screenshot'
    const type = typeof a.mime === 'string' ? a.mime : a.content_type
    const mime = screenshot ? (type === 'image/jpeg' ? 'image/jpeg' : 'image/png') : mimeFor(String(a.name || ''), type)
    return {
      kind: a.kind === 'image' && !isImage(mime) ? 'file' : a.kind,
      mime,
      name: baseName(typeof a.name === 'string' ? a.name : screenshot ? 'Screenshot' : 'file'),
      size: Math.max(0, Math.trunc(Number(a.size)) || 0),
      width: Math.max(0, Math.trunc(Number(a.width)) || 0),
      height: Math.max(0, Math.trunc(Number(a.height)) || 0),
      url: typeof a.url === 'string' && isAppAssetUrl(a.url) ? a.url : null,
    }
  })
}

function validMessage (input) {
  if (!input || typeof input !== 'object') return null
  const id = validId(input.id)
  const attachments = validAttachments(input.attachments)
  const screenshot = attachments.some((a) => a.kind === 'screenshot')
  // A screenshot sent with no words still shows as a bubble; files with no
  // words are their cards alone.
  const role = ROLES.includes(input.role) ? input.role : 'assistant'
  // The Manager's action tags (<open_chat … />) never reach a bubble
  // (chat-directives.js); what the user typed is shown as typed.
  const raw = role === 'user' || typeof input.body !== 'string' ? input.body : directives.strip(input.body)
  const body = cleanBody(raw, MAX_BODY) || (screenshot && attachments.length === 1 ? SCREENSHOT_ONLY_BODY : '')
  // A reply's action cards (chat-actions.js: finished ones with a page to
  // open), from a server with manager.message_actions.v1; absent otherwise.
  const actions = role === 'assistant' ? chatActions.validActions(input.actions, { isAppUrl }) : []
  // A reply answered on the web because the person's coding-CLI login had
  // expired: one quiet line and "Sign in again" (validNotice).
  const notice = role === 'assistant' ? validNotice(input.notice) : null
  // A Manager reply the person asked to hear (voice-memo-view.js): the
  // audio url stays with main, a page gets the state and the words.
  const memo = role === 'assistant' ? voiceMemo.validVoiceMemo(input.voice_memo, { isAppUrl }) : null
  if (!id || (!body && !attachments.length && !actions.length && !(memo && memo.transcript))) return null
  let message = { id, role, body: body || (memo ? memo.transcript.slice(0, MAX_BODY) : ''), created_at: validTime(input.created_at) }
  if (actions.length) message.actions = actions
  if (notice) message.notice = notice
  if (memo) message.voice_memo = memo
  if (!attachments.length) return message
  message = screenshot ? { ...message, screenshot: true, attachments } : { ...message, attachments }
  return message
}

// A Manager reply's `notice` (docs/desktop-widget.md, Conversations →
// messages; the mobile API's object): only kind runtime_login_expired, and
// only with the device it is about. Any other kind is ignored.
//   { kind, text, device_id, machine, runtime, runtime_name, profile, action: { label } | null }
const NOTICE_KINDS = Object.freeze(['runtime_login_expired'])
function validNotice (input) {
  // The recovery card (batch 2108 C1): another provider answered, with the
  // buttons that apply (provider-notice.js).
  // Told by its code and actions, whatever the kind (provider-notice.js).
  if (providerNotice.isRecovery(input)) return providerNotice.validProviderNotice(input)
  if (input && typeof input === 'object' && input.kind === providerNotice.KIND) return null
  if (!input || typeof input !== 'object' || !NOTICE_KINDS.includes(input.kind)) return null
  const deviceId = validId(input.device_id)
  const text = cleanText(input.text, 300)
  if (!deviceId || !text) return null
  const label = input.action && typeof input.action === 'object' ? cleanText(input.action.label, 40) : ''
  return {
    kind: input.kind,
    text,
    device_id: deviceId,
    machine: cleanText(input.machine, 80) || null,
    runtime: cleanText(input.runtime, 40) || null,
    runtime_name: cleanText(input.runtime_name, 80) || null,
    profile: cleanText(input.profile, 80) || null,
    action: label ? { label } : null,
  }
}

// What a page may see of a notice: its line and its button's label, keyed
// by the message (the page sends that back; main has the rest).
const rendererNotice = (m) => {
  if (!m || !m.notice) return null
  if (m.notice.kind === providerNotice.KIND) return providerNotice.rendererProviderNotice(m.id, m.notice)
  return { id: m.id, kind: m.notice.kind, text: m.notice.text, label: m.notice.action ? m.notice.action.label : null }
}

// A message as a page may see it: its action cards without their urls (the
// page sends back an id; main opens the url it validated), its notice
// without the device details.
function rendererMessage (m) {
  if (!m || (!Array.isArray(m.actions) && !m.notice && !m.voice_memo)) return m
  const out = { ...m }
  if (Array.isArray(m.actions)) out.actions = chatActions.rendererActions(m.actions)
  if (m.notice) out.notice = rendererNotice(m)
  if (m.voice_memo) out.voice_memo = voiceMemo.rendererVoiceMemo(m.voice_memo)
  return out
}

// A ready voice memo's audio url, on a message of a conversation main
// holds, by message id; null if there is none to fetch.
function voiceMemoUrlIn (conversation, messageId) {
  const id = typeof messageId === 'string' ? messageId : null
  if (!id || !conversation || !Array.isArray(conversation.messages)) return null
  const m = conversation.messages.find((x) => x && x.id === id)
  return m && m.voice_memo && m.voice_memo.state === 'ready' ? m.voice_memo.audio_url : null
}

// The notice on a message of a conversation main holds, by message id.
function noticeIn (conversation, messageId) {
  const id = typeof messageId === 'string' ? messageId : null
  if (!id || !conversation || !Array.isArray(conversation.messages)) return null
  const m = conversation.messages.find((x) => x && x.id === id && x.notice)
  return m ? m.notice : null
}

// The url of a card in a conversation main holds, by its id; null if none.
function actionIn (conversation, actionId) {
  const id = typeof actionId === 'string' ? actionId : null
  if (!id || !conversation || !Array.isArray(conversation.messages)) return null
  for (const m of conversation.messages) {
    const hit = Array.isArray(m && m.actions) ? m.actions.find((a) => a.id === id) : null
    if (hit) return hit
  }
  return null
}

// The server refused the attachment (the confirmed contract): 413
// { error: 'attachment_too_large' } or 422 { error: 'attachment_invalid' }.
// Null for any other answer.
const ATTACHMENT_ERRORS = Object.freeze(['attachment_too_large', 'attachment_invalid'])
function attachmentError (res) {
  if (!res) return null
  const code = res.json && typeof res.json === 'object' ? res.json.error : null
  if (ATTACHMENT_ERRORS.includes(code)) return code
  return res.status === 413 ? 'attachment_too_large' : null
}

// The server's sentence for that refusal ("report.pdf is over the 20 MB
// limit."), plain text, for the tray; '' when it sent none.
function attachmentMessage (res) {
  const message = res && res.json && typeof res.json === 'object' ? res.json.message : null
  return cleanText(message, 300)
}

function validPending (input) {
  if (!input || typeof input !== 'object') return null
  const id = validId(input.id)
  if (!id || !PENDING_KINDS.includes(input.kind)) return null
  const question = input.kind === 'question'
  const questions = Math.trunc(Number(input.questions_count))
  return {
    id,
    kind: input.kind,
    prompt: cleanBody(stripTags(input.prompt), MAX_PROMPT) || (question ? 'Question' : 'Approve this?'),
    detail: cleanBody(stripTags(input.detail), MAX_PROMPT),
    options: question ? validOptions(input.options) : [],
    allow_other: question && input.allow_other !== false,
    multiple: question && input.multiple === true,
    questions_count: Number.isFinite(questions) && questions > 1 ? Math.min(questions, 20) : 1,
    ...alwaysAllowFrom(input),
  }
}

// "Always allow" on a Manager proposal: only an approval, only when the
// server says this card may offer it, in the server's words or the plain
// ones. {} when not offered, so an older server's card is unchanged.
function alwaysAllowFrom (input) {
  if (!input || input.kind !== 'approval' || input.always_allow !== true) return {}
  return { always_allow: true, always_allow_label: cleanText(stripTags(input.always_allow_label), MAX_ALLOW_LABEL) || 'Always allow' }
}

// What is running for this conversation right now: only what the "Working
// on …" line needs. A missing field is nothing running.
function runningWorkFrom (input) {
  const list = Array.isArray(input.running_work) ? input.running_work : input.thread && typeof input.thread === 'object' ? input.thread.running_work : null
  if (!Array.isArray(list)) return []
  return list.slice(0, MAX_RUNNING).map((item) => {
    const id = item && typeof item === 'object' ? validId(item.id) : null
    // `stoppable` (Grok parity P6): the item has its own Stop, so "Stop
    // all work" may stop it (widget-feed.js stopWork).
    return id ? { id, title: cleanText(item.title, MAX_WORK_TITLE), ...(item.stoppable === true ? { stoppable: true } : {}) } : null
  }).filter(Boolean)
}

// The turn in flight, as text only: its live line ("Searching the web",
// "Thinking"), its steps in order and the model. Null
// when there is none (an older server sends no `working`), or nothing in it
// is usable.
function workingFrom (input) {
  const w = input.working && typeof input.working === 'object' && !Array.isArray(input.working) ? input.working : null
  if (!w) return null
  const list = Array.isArray(w.steps) ? w.steps : []
  const steps = list.map((step) => {
    const label = step && typeof step === 'object' ? cleanText(step.label, MAX_STEP_LABEL) : ''
    if (!label) return null
    const state = typeof step.state === 'string' ? STEP_STATES[step.state.trim().toLowerCase()] : null
    return { label, state: state || 'done' }
  }).filter(Boolean).slice(-MAX_STEPS)
  const label = cleanText(w.label, MAX_STEP_LABEL)
  const model = cleanText(w.model, MAX_MODEL)
  return label || steps.length || model ? { label: label || null, steps, model: model || null } : null
}

function conversationFrom (input, expectedBotId) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null
  const botId = validId(input.bot_id)
  if (!botId || (expectedBotId && botId !== validId(expectedBotId))) return null
  const messages = Array.isArray(input.messages)
    ? input.messages.slice(-MESSAGE_LIMIT * 2).map(validMessage).filter(Boolean).slice(-MESSAGE_LIMIT)
    : []
  // Which conversation this is (main checks a pinned chat got the one it
  // asked for); never sent to the renderer.
  const conversationId = validId(input.session_id) || validId(input.thread_id)
  const runningWork = runningWorkFrom(input)
  const working = workingFrom(input)
  // Handed-off work that stopped before it finished, with its Resume path
  // (chat-interrupted.js); main keeps the path, a page gets the rest.
  const interrupted = chatInterrupted.validInterrupted(input.interrupted, { isAppUrl })
  return {
    bot_id: botId,
    url: validAppUrl(input.url),
    conversation_id: conversationId,
    messages,
    pending: validPending(input.pending),
    ...(runningWork.length ? { running_work: runningWork } : {}),
    ...(input.outcome === 'responded' ? { responded: true } : {}),
    ...(working ? { working } : {}),
    ...(interrupted.length ? { interrupted } : {}),
    ...(input.outcome === 'resumed' ? { resumed: true } : {}),
  }
}

// An interrupted piece of a conversation main holds, by its id; null if none.
function interruptedIn (conversation, pieceId) {
  const id = typeof pieceId === 'string' ? pieceId : null
  if (!id || !conversation || !Array.isArray(conversation.interrupted)) return null
  return conversation.interrupted.find((i) => i.id === id) || null
}

// What the widget renderer may ask main to send — rebuilt like everything
// else, since a compromised renderer is still untrusted input to main.
// `attachment` never comes from the renderer: it is the screenshot main is
// holding for this bot (screen-share.js attachmentPayload), and with one the
// text may be empty ("here's my screen"). `newThread` (the island's "New
// session", Manager only) asks the server for a new thread instead of the
// latest; a pinned conversation wins over it. `requestId` (main's, one per
// send and the same when the same words are sent again after a failure)
// rides as `request_id`: the server answers a repeat with the thread and
// message the first POST made, so a send whose answer was lost never makes
// a second thread (Manager::Turn).
//
// `files` are the files main holds staged for this chat (staged-files.js:
// [{ name, mime, bytes }]); with them the message goes as multipart
// `files[]` (multipartBody) and the text may be empty. Their names are file
// names only; nothing about where they were on this computer is sent.
function composeFrom (input, { attachment = null, conversationId = null, newThread = false, requestId = null, files = null } = {}) {
  if (!input || typeof input !== 'object') return null
  const botId = validId(input.bot_id)
  const body = cleanBody(input.body, MAX_COMPOSE)
  const uploads = (Array.isArray(files) ? files : [])
    .filter((f) => f && f.bytes instanceof Uint8Array && f.bytes.length > 0)
    .map((f) => ({ name: baseName(f.name), mime: mimeFor(f.name, f.mime), bytes: f.bytes }))
  if (!botId || (!body && !attachment && !uploads.length)) return null
  const fresh = newThread === true && !validId(conversationId) ? { new_thread: true } : {}
  const once = typeof requestId === 'string' && REQUEST_ID.test(requestId) ? { request_id: requestId } : {}
  return {
    botId,
    path: botPath(botId, 'messages'),
    body: pinTo(attachment ? { body, attachments: [attachment], ...fresh, ...once } : { body, ...fresh, ...once }, conversationId),
    ...(uploads.length ? { files: uploads } : {}),
    // An upload of a few MB needs longer than a text reply.
    ...(attachment || uploads.length ? { timeoutMs: uploads.length ? UPLOAD_TIMEOUT_MS : ATTACHMENT_TIMEOUT_MS } : {}),
  }
}

// The fields as form-data names: { body, attachments: [{ kind, … }] } →
// [['body', …], ['attachments[0][kind]', …]] (Rails reads them back as the
// same params). Strings, numbers and booleans only.
function formFields (value, prefix = '') {
  if (value === null || value === undefined) return []
  if (Array.isArray(value)) return value.flatMap((v, i) => formFields(v, `${prefix}[${i}]`))
  if (typeof value === 'object') return Object.entries(value).flatMap(([k, v]) => formFields(v, prefix ? `${prefix}[${k}]` : k))
  return [[prefix, String(value)]]
}

// A multipart/form-data body: the message's fields, then each file as
// `files[]`. → { body: Buffer, contentType }.
function multipartBody (fields, files, boundary = `----cma${Date.now().toString(16)}${Math.random().toString(16).slice(2)}`) {
  const quote = (v) => String(v).replace(/[\r\n"]/g, (c) => (c === '"' ? '%22' : ' '))
  const parts = []
  for (const [name, value] of formFields(fields)) {
    parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${quote(name)}"\r\n\r\n${value}\r\n`, 'utf8'))
  }
  for (const f of files || []) {
    parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="files[]"; filename="${quote(baseName(f.name))}"\r\nContent-Type: ${mimeFor(f.name, f.mime)}\r\n\r\n`, 'utf8'))
    parts.push(Buffer.from(f.bytes))
    parts.push(Buffer.from('\r\n'))
  }
  parts.push(Buffer.from(`--${boundary}--\r\n`))
  return { body: Buffer.concat(parts), contentType: `multipart/form-data; boundary=${boundary}` }
}

// Can the widget answer this bot's pending card itself? Questions, yes —
// except the manager's (it asks in replies); approvals, always.
function canReply (bot, kind) {
  if (!bot) return false
  return kind === 'approval' || (kind === 'question' && !bot.isManager)
}

// The bot the renderer named, if the widget state has it waiting for this
// kind of reply.
function waitingBot (state, botId, kind) {
  const bot = botById(state, validId(botId))
  return bot && bot.state.waiting === kind && canReply(bot, kind) ? bot : null
}

// The card the user answered, when the renderer says (so a card that
// changed under them isn't answered with the old card's choices); the server
// defaults to the one pending now.
function withPendingId (body, input) {
  const pendingId = validId(input.pending_id)
  return pendingId ? { pending_id: pendingId, ...body } : body
}

// { bot_id, pending_id?, option_ids, text } or { bot_id, pending_id?, skip }
function answerFrom (input, state, { conversationId = null } = {}) {
  if (!input || typeof input !== 'object') return null
  const bot = waitingBot(state, input.bot_id, 'question')
  if (!bot) return null
  const optionIds = Array.isArray(input.option_ids)
    ? [...new Set(input.option_ids.map((v) => (typeof v === 'string' ? cleanText(v, 200) : '')).filter(Boolean))].slice(0, MAX_OPTIONS)
    : []
  const text = cleanBody(input.text, MAX_COMPOSE)
  const skip = input.skip === true
  if (!skip && optionIds.length === 0 && !text) return null
  return { botId: bot.id, path: botPath(bot.id, 'answer'), body: pinTo(withPendingId(skip ? { skip: true } : { option_ids: optionIds, text }, input), conversationId) }
}

// { bot_id, pending_id?, decision: 'approve' | 'decline' }
function decisionFrom (input, state, { conversationId = null } = {}) {
  if (!input || typeof input !== 'object' || !DECISIONS.includes(input.decision)) return null
  const bot = waitingBot(state, input.bot_id, 'approval')
  if (!bot) return null
  // Only the Manager's proposals can be always-allowed (a rule names a
  // Manager tool); a bot's plan has no such decision.
  if (input.decision === 'always_allow' && !bot.isManager) return null
  return { botId: bot.id, path: botPath(bot.id, 'approval'), body: pinTo(withPendingId({ decision: input.decision }, input), conversationId) }
}

// The pending card from the widget state (which carries the first
// question's options), for when there is no conversation yet.
function pendingFromState (bot) {
  if (!bot || !bot.state.waiting) return null
  const kind = bot.state.waiting
  const question = kind === 'question'
  return {
    id: bot.state.message_id || bot.state.session_id || bot.state.run_id || bot.id,
    kind,
    prompt: bot.state.detail || stateLabel(bot),
    detail: '',
    options: question ? bot.state.options : [],
    allow_other: question && (bot.state.allow_other || bot.state.options.length === 0),
    multiple: question && bot.state.multiple,
    questions_count: bot.state.questions_count,
    // Several questions on one card: answered in the app, where they can
    // all be seen together.
    actionable: canReply(bot, kind) && bot.state.questions_count === 1,
  }
}

// What the popover is sent: the server's conversation when there is one,
// with the pending card from the widget state when the conversation has none
// (or there is no conversation endpoint yet).
function popoverConversation (botId, conversation, state) {
  const bot = botById(state, validId(botId))
  const pending = conversation
    // A card with several questions is answered in the app, where they
    // can all be seen together.
    ? (conversation.pending ? { ...conversation.pending, actionable: canReply(bot, conversation.pending.kind) && conversation.pending.questions_count === 1 } : null)
    : pendingFromState(bot)
  return {
    bot_id: validId(botId),
    messages: conversation ? conversation.messages.map(rendererMessage) : [],
    history: Boolean(conversation),
    pending,
    ...(conversation && conversation.running_work ? { running_work: conversation.running_work } : {}),
    ...(conversation && conversation.responded ? { responded: true } : {}),
    ...(conversation && conversation.working ? { working: conversation.working } : {}),
    ...(conversation && conversation.interrupted ? { interrupted: chatInterrupted.rendererInterrupted(conversation.interrupted) } : {}),
  }
}

// "A", "B", … for the lettered options (and their keyboard shortcuts).
function optionLetter (index) {
  return index >= 0 && index < 26 ? String.fromCharCode(65 + index) : ''
}

module.exports = {
  alwaysAllowFrom,
  MESSAGE_LIMIT,
  ATTACHMENT_TIMEOUT_MS,
  SCREENSHOT_ONLY_BODY,
  ATTACHMENT_ERRORS,
  attachmentError,
  attachmentMessage,
  multipartBody,
  formFields,
  UPLOAD_TIMEOUT_MS,
  messagesPath,
  botPath,
  cleanBody,
  conversationFrom,
  rendererMessage,
  actionIn,
  voiceMemoUrlIn,
  interruptedIn,
  validNotice,
  rendererNotice,
  noticeIn,
  composeFrom,
  answerFrom,
  decisionFrom,
  pendingFromState,
  popoverConversation,
  optionLetter,
}
