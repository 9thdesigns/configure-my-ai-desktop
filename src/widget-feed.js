'use strict'

// Where the widget state comes from, and how the shell changes it.
//
// Two sources, one store:
//   1. the page — the site calls window.cmaiDesktop.widget.publish(state)
//      whenever the needs-you count or the focus changes (src/preload.js →
//      cfa:widget-publish in main.js). Free, instant, and no second auth.
//   2. the server — main fetches GET /desktop/widget.json itself with the
//      default session's cookies, for when the main window is closed, on
//      another page, or offline-then-back. Polled at most every 30s, and
//      skipped while the page is publishing.
// Both go through widgetStateFrom (widget-state.js) before they are stored.
//
// Changes the shell makes (focus a bot, pin one to the dock, switch
// workspace, hide the widget) are applied to the store at once, so the menu
// bar answers the click, then sent to the server; the server's reply (the
// full widget state) replaces the guess.
//
// The transport is injected, so everything but electronRequest is testable
// without Electron (test/widget-feed.test.js).

const { widgetStateFrom, validId } = require('./widget-state')
const { messagesPath, conversationFrom, composeFrom, answerFrom, decisionFrom, attachmentError, attachmentMessage, multipartBody } = require('./widget-chat')
const { threadsPath, threadsResult } = require('./widget-threads')
const { RESUME_PATH } = require('./chat-interrupted')
const { providerActionsPath } = require('./provider-notice')
const { APP_URL, isAppUrl } = require('./url-policy')

const WIDGET_JSON_PATH = '/desktop/widget.json'
const WIDGET_PATH = '/desktop/widget'
const POLL_MS = 30_000
// A page publish this recent means the page is alive and keeping us current.
const PAGE_FRESH_MS = 25_000
const REQUEST_TIMEOUT_MS = 10_000
const MAX_BODY_BYTES = 512 * 1024

// The Rails CSRF token the server includes in widget.json (csrf_token) so
// main's own PATCH/POSTs pass forgery protection. Never stored with the
// state, never forwarded to a renderer.
const CSRF = /^[A-Za-z0-9+/=_-]{20,200}$/

// Where a redirect from a write went: sign-in means the session is gone.
function redirectsToSignIn (location) {
  if (typeof location !== 'string' || !location) return false
  try {
    return /^\/(users\/)?(sign_in|login|session)(\/|$|\?)/.test(new URL(location, APP_URL).pathname)
  } catch {
    return true
  }
}

function workspaceSwitchPath (id) {
  const valid = validId(id)
  return valid ? `/workspaces/${encodeURIComponent(valid)}/switch` : null
}

function createWidgetStore ({ now = Date.now } = {}) {
  let state = null
  let lastPagePublish = 0
  const listeners = new Set()

  const emit = () => { for (const fn of listeners) fn(state) }

  return {
    get: () => state,
    // input from the page or the server; false (and nothing changes) when it
    // fails validation. origin: where it came from — avatar markup is only
    // kept when that is our own app origin (cfa-avatar.js).
    apply (input, source, { origin = null } = {}) {
      const next = widgetStateFrom(input, { trusted: isAppUrl(origin) })
      if (!next) return false
      if (source === 'page') lastPagePublish = now()
      state = next
      emit()
      return true
    },
    // An optimistic local edit; the function gets a copy and returns the new
    // state, which is re-validated like any other input. The copy holds only
    // what an earlier apply already sanitised (avatar trees are re-checked
    // structurally), so it keeps its trust.
    update (fn) {
      if (!state) return false
      const next = widgetStateFrom(fn(structuredClone(state)), { trusted: true })
      if (!next) return false
      state = next
      emit()
      return true
    },
    // Signed out: nothing stale stays in the menu bar.
    clear () {
      if (state === null) return
      state = null
      emit()
    },
    pageIsFresh: () => now() - lastPagePublish < PAGE_FRESH_MS,
    onChange (fn) {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
  }
}

// request({ method, path, body, csrfToken }) → Promise<{ status, json }>;
// status 0 means it never got an answer.
function createWidgetFeed ({ store, request, stream = null, onStream = () => {}, setIntervalFn = setInterval, clearIntervalFn = clearInterval }) {
  let csrfToken = null
  let timer = null
  let signedIn = null

  // A write's answer: the endpoints that reply with a redirect (the plan and
  // question forms) succeeded unless the redirect is to sign-in.
  const writeOk = (res) => (res.status >= 200 && res.status < 300) || (res.status >= 300 && res.status < 400 && !redirectsToSignIn(res.location))

  const takeResponse = (res) => {
    if (!res || res.status !== 200 || !res.json || typeof res.json !== 'object') return false
    if (typeof res.json.csrf_token === 'string' && CSRF.test(res.json.csrf_token)) csrfToken = res.json.csrf_token
    // Every request goes to APP_URL (electronRequest refuses anything else);
    // the response says where it actually came from.
    return store.apply(res.json, 'server', { origin: res.url || APP_URL })
  }

  async function refresh () {
    const res = await request({ method: 'GET', path: WIDGET_JSON_PATH })
    if (res.status === 401 || res.status === 403 || (res.status >= 300 && res.status < 400)) {
      signedIn = false
      csrfToken = null
      store.clear()
      onStream(null)
    }
    const ok = takeResponse(res)
    if (ok) {
      signedIn = true
      // The signed push stream for this user's widget (widget-cable.js).
      if (res.stream) onStream(res.stream)
    }
    return ok
  }

  // A write. Every request carries X-CMA-Desktop: 1, which the server
  // accepts in place of a CSRF token (electronRequest), so there is nothing
  // to fetch first; the token from widget.json rides along when we have one.
  // A 422 may still be a stale token: refresh and retry, once.
  async function write (method, path, body, timeoutMs, files) {
    const extra = { ...(timeoutMs ? { timeoutMs } : {}), ...(files && files.length ? { files } : {}) }
    const res = await request({ method, path, body, csrfToken, ...extra })
    if (res.status !== 422) return res
    // The server refused an attachment: a fresh token won't change that, and
    // resending a few MB to hear it again is waste.
    if (attachmentError(res)) return res
    await refresh()
    return request({ method, path, body, csrfToken, ...extra })
  }

  // A settings write. The store was already updated optimistically; if the
  // server refuses (422: a 13th seat, a bot the person lost) or can't be
  // reached, refetch so the guess doesn't linger until the next poll.
  async function send (method, path, body) {
    const ok = takeResponse(await write(method, path, body))
    if (!ok) await refresh().catch(() => {})
    return ok
  }

  // The popover's conversation calls answer with the conversation, not the
  // widget state; null when the request or its answer is no good. A reply
  // usually changes the bot's mood and the needs-you count, so the widget
  // state is refreshed after every write.
  async function conversationWrite (command) {
    if (!command) return null
    const res = await write('POST', command.path, command.body, command.timeoutMs, command.files)
    refresh().catch(() => {})
    if (res.status >= 200 && res.status < 300) return conversationFrom(res.json, command.botId)
    // Only a send that carried a screenshot or files can be refused for them.
    const refused = (command.body && command.body.attachments) || command.files ? attachmentError(res) : null
    if (!refused) return null
    const message = attachmentMessage(res)
    return message ? { attachment_error: refused, attachment_message: message } : { attachment_error: refused }
  }

  async function stopWrite (botId, tail, conversationId) {
    const id = validId(botId)
    if (!id) return null
    const pinned = validId(conversationId)
    const res = await write('POST', `/desktop/widget/bots/${encodeURIComponent(id)}/${tail}`, pinned ? { conversation_id: pinned } : {})
    refresh().catch(() => {})
    const body = res.json && typeof res.json === 'object' ? res.json : null
    if (res.status >= 200 && res.status < 300) {
      const conversation = conversationFrom(body, id)
      return conversation ? { conversation } : null
    }
    if (res.status === 404 || res.status === 422) {
      const error = (body && typeof body.error === 'string' ? body.error : '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 300)
      return { error: error || 'That couldn’t be stopped.' }
    }
    return null
  }

  return {
    refresh,
    isSignedIn: () => signedIn,
    start () {
      if (timer) return
      refresh().catch(() => {})
      timer = setIntervalFn(() => {
        if (store.pageIsFresh()) return
        refresh().catch(() => {})
      }, POLL_MS)
    },
    stop () {
      if (timer) clearIntervalFn(timer)
      timer = null
    },

    async setFocus (botId) {
      const id = validId(botId)
      if (!id) return false
      store.update((s) => ({ ...s, focused_bot_id: id }))
      return send('PATCH', WIDGET_PATH, { focused_bot_id: id })
    },

    // Pin a bot to the dock (add_seat) or take it off (remove_seat); the
    // manager's seat is not the shell's to remove.
    async setPinned (botId, pinned) {
      const id = validId(botId)
      const state = store.get()
      if (!id || !state || id === state.manager?.id) return false
      store.update((s) => {
        for (const seat of s.seats) if (seat.bot_id === id) seat.pinned = Boolean(pinned)
        return s
      })
      return send('PATCH', WIDGET_PATH, pinned ? { add_seat: id } : { remove_seat: id })
    },

    // Pause or resume a bot (the tray / dock "Active" switch). Optimistic:
    // the status flips at once and the server's state replaces it.
    async setActive (botId, active) {
      const id = validId(botId)
      if (!id || !store.get()) return false
      store.update((s) => {
        const bot = s.manager?.id === id ? s.manager : s.seats.find((seat) => seat.bot_id === id)
        if (bot) bot.state.status = active ? null : 'paused'
        return s
      })
      const res = await write('POST', `/desktop/widget/bots/${encodeURIComponent(id)}/${active ? 'resume' : 'pause'}`, {})
      await refresh().catch(() => {})
      return writeOk(res)
    },

    // The dock's full order: seats is every pinned id, manager included.
    async setSeatOrder (ids) {
      const state = store.get()
      if (!state || !Array.isArray(ids)) return false
      // The pinned seats only: the manager is always docked and is not one.
      const managerId = state.manager?.id || 'manager'
      const seats = [...new Set(ids.map(validId).filter((id) => id && id !== managerId && id !== 'manager'))]
      return send('PATCH', WIDGET_PATH, { seats })
    },

    async setEnabled (enabled) {
      return send('PATCH', WIDGET_PATH, { enabled: Boolean(enabled) })
    },

    async conversation (botId, conversationId = null, { limit } = {}) {
      const path = messagesPath(botId, conversationId, limit)
      if (!path) return null
      const res = await request({ method: 'GET', path })
      return res.status === 200 ? conversationFrom(res.json, botId) : null
    },
    // The recents card's list (widget-threads.js): { status: 'ok', threads },
    // { status: 'unsupported' } on an older server (404), or null.
    async threads (botId) {
      const path = threadsPath(botId)
      if (!path) return null
      return threadsResult(await request({ method: 'GET', path }))
    },
    // The reply as it is written (reply-stream.js): stream({ path, onStatus,
    // onChunk, onEnd }) → { close() }, or null where there is no streaming
    // transport (the caller polls instead).
    openStream: (input) => (stream ? stream(input) : null),
    sendMessage: (input, options) => conversationWrite(composeFrom(input, options)),
    answer: (input, options) => conversationWrite(answerFrom(input, store.get(), options)),
    decide: (input, options) => conversationWrite(decisionFrom(input, store.get(), options)),

    // Resume a piece of handed-off work that was interrupted (a
    // conversation's `interrupted`, chat-interrupted.js). `path` is the one
    // main validated from resume_url, and must be this bot's own. Answers
    // { conversation } on 200, { error, conversation } on a refusal with
    // the server's sentence, or null when the server couldn't be reached.
    async resumePiece (botId, path, { conversationId = null } = {}) {
      const id = validId(botId)
      const m = typeof path === 'string' ? RESUME_PATH.exec(path) : null
      if (!id || !m || m[1] !== id) return null
      const pinned = validId(conversationId)
      const res = await write('POST', path, pinned ? { conversation_id: pinned } : {})
      refresh().catch(() => {})
      const body = res.json && typeof res.json === 'object' ? res.json : null
      if (res.status >= 200 && res.status < 300) {
        const conversation = conversationFrom(body, id)
        return conversation ? { conversation } : null
      }
      if (res.status === 422 || res.status === 404) {
        const error = (body && typeof body.error === 'string' ? body.error : '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 300)
        const conversation = body && body.conversation ? conversationFrom(body.conversation, id) : null
        return { error: error || 'That couldn’t be resumed.', ...(conversation ? { conversation } : {}) }
      }
      return null
    },

    // Grok parity P6. "Stop reply": POST /desktop/widget/bots/:id/stop stops
    // only the reply being written; "Stop all work" stops each running_work
    // item that says it is stoppable, one POST .../pieces/:piece_id/stop at
    // a time, so what stops is exactly what the person was shown. Both
    // answer { conversation } (the fresh one), { error } on a refusal, or
    // null when the server couldn't be reached.
    stopReply: (botId, { conversationId = null } = {}) => stopWrite(botId, 'stop', conversationId),
    stopWork (botId, pieceId, { conversationId = null } = {}) {
      const piece = validId(pieceId)
      return piece ? stopWrite(botId, `pieces/${encodeURIComponent(piece)}/stop`, conversationId) : Promise.resolve(null)
    },

    // One of a recovery card's actions (provider-notice.js): POST
    // /desktop/widget/messages/:id/provider_actions { id, credential_id? }
    // → { status, json }. The body is main's, rebuilt from the notice it
    // validated.
    providerAction (messageId, body) {
      const path = providerActionsPath(messageId)
      if (!path || !body || typeof body.id !== 'string') return Promise.resolve(null)
      const out = { id: body.id, ...(typeof body.credential_id === 'string' ? { credential_id: body.credential_id } : {}) }
      return write('POST', path, out).then((res) => { refresh().catch(() => {}); return res })
    },

    // Sign a coding CLI in again on another computer (a Manager reply's
    // notice, docs/desktop-widget.md): POST /devices/:id/runtime-login
    // { runtime, profile } → { status, json: { sign_in_url, … } }.
    runtimeLogin (deviceId, { runtime = null, profile = null } = {}) {
      const id = validId(deviceId)
      if (!id) return Promise.resolve(null)
      return write('POST', `/devices/${encodeURIComponent(id)}/runtime-login`, { runtime, profile })
    },

    async switchWorkspace (workspaceId) {
      const path = workspaceSwitchPath(workspaceId)
      if (!path) return false
      const res = await request({ method: 'POST', path, body: {}, csrfToken })
      if (res.status !== 200 || res.json?.ok !== true) return false
      return refresh()
    },
  }
}

// The real transport: Electron's net module on the default session, so the
// signed-in cookies go with it and nothing ever passes through a renderer.
// Redirects are not followed — an expired session redirects to sign-in, and
// that is "signed out", not a page to parse.
// With `files` ([{ name, mime, bytes }]) the body goes as multipart/form-data
// (widget-chat.js multipartBody), its fields beside them.
const MAX_UPLOAD_TIMEOUT_MS = 300_000
function electronRequest ({ method, path, body, csrfToken, timeoutMs = REQUEST_TIMEOUT_MS, files = null }) {
  const { net, session } = require('electron')
  const url = `${APP_URL}${path}`
  if (!isAppUrl(url)) return Promise.resolve({ status: 0 })

  return new Promise((resolve) => {
    let settled = false
    const done = (result) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(result)
    }

    let req
    try {
      req = net.request({ method, url, session: session.defaultSession, useSessionCookies: true, redirect: 'manual' })
    } catch {
      done({ status: 0 })
      return
    }
    const multipart = method !== 'GET' && Array.isArray(files) && files.length ? multipartBody(body || {}, files) : null
    const ceiling = multipart ? MAX_UPLOAD_TIMEOUT_MS : 120_000
    const timer = setTimeout(() => { try { req.abort() } catch {} done({ status: 0 }) }, Math.min(Math.max(Number(timeoutMs) || REQUEST_TIMEOUT_MS, REQUEST_TIMEOUT_MS), ceiling))

    req.setHeader('Accept', 'application/json')
    req.setHeader('X-Requested-With', 'XMLHttpRequest')
    // The server's desktop-widget marker; with Origin absent or ours it is
    // also accepted in place of the CSRF token (docs/desktop-widget.md).
    req.setHeader('X-CMA-Desktop', '1')
    if (method !== 'GET') {
      req.setHeader('Content-Type', multipart ? multipart.contentType : 'application/json')
      req.setHeader('Origin', APP_URL)
      if (csrfToken) req.setHeader('X-CSRF-Token', csrfToken)
    }

    req.on('redirect', (statusCode, _method, location) => {
      try { req.abort() } catch {}
      done({ status: statusCode, location })
    })
    req.on('error', () => done({ status: 0 }))
    req.on('abort', () => done({ status: 0 }))
    req.on('response', (res) => {
      const chunks = []
      let size = 0
      res.on('data', (chunk) => {
        size += chunk.length
        if (size > MAX_BODY_BYTES) {
          try { req.abort() } catch {}
          done({ status: 0 })
          return
        }
        chunks.push(chunk)
      })
      res.on('end', () => {
        let json = null
        try { json = JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch {}
        const stream = res.headers['x-cma-widget-stream']
        done({ status: res.statusCode, json, url, stream: Array.isArray(stream) ? stream[0] : stream })
      })
      res.on('error', () => done({ status: 0 }))
    })

    if (multipart) req.end(multipart.body)
    else req.end(method === 'GET' || body === undefined ? undefined : JSON.stringify(body))
  })
}

// The streaming transport (reply-stream.js): GET path as Server-Sent Events on
// the default session, the same rules as electronRequest (our origin only, no
// redirects followed) but no total timeout — it ends when the server hangs up
// or close() is called. onStatus(httpStatus) first (0: never connected), then
// onChunk(string)s, then onEnd().
function electronStream ({ path, onStatus, onChunk, onEnd }) {
  const { net, session } = require('electron')
  const url = `${APP_URL}${path}`
  let req = null
  let ended = false
  const end = () => { if (!ended) { ended = true; onEnd() } }
  if (!isAppUrl(url)) {
    queueMicrotask(() => { onStatus(0); end() })
    return { close () {} }
  }
  try {
    req = net.request({ method: 'GET', url, session: session.defaultSession, useSessionCookies: true, redirect: 'manual' })
  } catch {
    queueMicrotask(() => { onStatus(0); end() })
    return { close () {} }
  }
  req.setHeader('Accept', 'text/event-stream')
  req.setHeader('Cache-Control', 'no-cache')
  req.setHeader('X-Requested-With', 'XMLHttpRequest')
  req.setHeader('X-CMA-Desktop', '1')
  req.on('redirect', () => { try { req.abort() } catch {} onStatus(0); end() })
  req.on('error', () => { onStatus(0); end() })
  req.on('abort', end)
  req.on('response', (res) => {
    onStatus(res.statusCode)
    if (res.statusCode !== 200) { try { req.abort() } catch {} end(); return }
    res.setEncoding?.('utf8')
    res.on('data', (chunk) => onChunk(typeof chunk === 'string' ? chunk : chunk.toString('utf8')))
    res.on('end', end)
    res.on('error', end)
    res.on('aborted', end)
  })
  req.end()
  return { close () { ended = true; try { req.abort() } catch {} } }
}

module.exports = {
  electronStream,
  WIDGET_JSON_PATH,
  WIDGET_PATH,
  POLL_MS,
  PAGE_FRESH_MS,
  workspaceSwitchPath,
  redirectsToSignIn,
  createWidgetStore,
  createWidgetFeed,
  electronRequest,
}
