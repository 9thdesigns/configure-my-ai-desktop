// The Manager's action cards under a reply, in the island and quick chat.
//
// A newer server (flag manager.message_actions.v1) sends a Manager reply
// that has cards with `actions` on the message (docs/desktop-widget.md in
// the Rails app, Conversations → messages):
//
//   action = { id (run id), type (tool), title, subtitle | null,
//              state: proposed | running | done | failed,
//              label: Confirm | Open | Retry | null,
//              target: null | { kind: 'url', url } | { kind: 'confirm', run_id },
//              payload }
//
// Only a finished action with a page to open is drawn: a card with its
// title, subtitle and an Open button. A Confirm already comes as the
// conversation's `pending` approval, so it isn't drawn twice. An older
// server sends no `actions`, and nothing is drawn.
//
//   validActions(list, { isAppUrl }) → main: what may be drawn, with its url
//                                      ({ id, type, title, subtitle, label, url, app })
//   rendererActions(list)            → the same without the url: a page only
//                                      ever sends back an id, and main opens
//                                      the url it validated
//   actionNodes(actions, document, { onOpen }) → the cards (safe nodes only)
//   noticeNode(notice, document, { onAction }) → a reply's notice line
//                                      ("Your Claude login … expired" + Sign in again)
//
// Loaded by the widget and island pages (window.ChatActions) and by node
// (widget-chat.js, island-composer.js; test/chat-actions.test.js).

(function (root, factory) {
  const api = factory()
  if (typeof module === 'object' && module.exports) module.exports = api
  else root.ChatActions = api
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict'

  const STATES = Object.freeze(['proposed', 'running', 'done', 'failed'])
  const MAX_ACTIONS = 6
  const MAX_TITLE = 120
  const MAX_SUBTITLE = 160
  const MAX_LABEL = 24
  const MAX_URL = 2048
  const ID = /^[A-Za-z0-9_-]{1,64}$/

  // eslint-disable-next-line no-control-regex
  const text = (value, max) => {
    if (typeof value !== 'string') return ''
    // eslint-disable-next-line no-control-regex
    const s = value.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim()
    return s.length <= max ? s : `${s.slice(0, max - 1)}…`
  }
  const validId = (value) => {
    if (typeof value === 'number') return Number.isSafeInteger(value) && value > 0 ? String(value) : null
    return typeof value === 'string' && ID.test(value) ? value : null
  }

  // An absolute http(s) URL with no credentials in it, else null.
  function actionUrl (value) {
    if (typeof value !== 'string' || !value || value.length > MAX_URL) return null
    let url
    try { url = new URL(value) } catch { return null }
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null
    if (url.username || url.password) return null
    return url.toString()
  }

  function validActions (list, { isAppUrl = () => false } = {}) {
    if (!Array.isArray(list)) return []
    const out = []
    const seen = new Set()
    for (const a of list.slice(0, 20)) {
      if (out.length >= MAX_ACTIONS) break
      if (!a || typeof a !== 'object') continue
      const id = validId(a.id)
      const title = text(a.title, MAX_TITLE)
      if (!id || seen.has(id) || !title || !STATES.includes(a.state)) continue
      const target = a.target && typeof a.target === 'object' ? a.target : null
      const url = target && target.kind === 'url' ? actionUrl(target.url) : null
      // Drawn: a finished action with a page to open.
      if (a.state !== 'done' || !url) continue
      seen.add(id)
      out.push({
        id,
        type: text(a.type, 60) || null,
        title,
        subtitle: text(a.subtitle, MAX_SUBTITLE) || null,
        label: text(a.label, MAX_LABEL) || 'Open',
        url,
        app: Boolean(isAppUrl(url)),
      })
    }
    return out
  }

  const rendererActions = (list) => (Array.isArray(list) ? list.map((a) => ({ id: a.id, title: a.title, subtitle: a.subtitle, label: a.label, app: a.app })) : [])

  function actionNodes (actions, doc, { onOpen = () => {} } = {}) {
    if (!Array.isArray(actions) || !actions.length) return null
    const wrap = doc.createElement('div')
    wrap.className = 'msg-actions'
    for (const a of actions) {
      if (!a || typeof a.id !== 'string' || typeof a.title !== 'string') continue
      const card = doc.createElement('div')
      card.className = 'action-card'
      card.dataset.actionId = a.id
      const words = doc.createElement('div')
      words.className = 'action-text'
      const title = doc.createElement('span')
      title.className = 'action-title'
      title.textContent = a.title
      words.append(title)
      if (a.subtitle) {
        const sub = doc.createElement('span')
        sub.className = 'action-subtitle'
        sub.textContent = a.subtitle
        words.append(sub)
      }
      const button = doc.createElement('button')
      button.type = 'button'
      button.className = 'action-open'
      button.textContent = a.label || 'Open'
      button.setAttribute('aria-label', `${a.label || 'Open'}: ${a.title}${a.app ? '' : ' (opens in your browser)'}`)
      button.addEventListener('click', (event) => { event.stopPropagation(); onOpen(a.id) })
      card.append(words, button)
      wrap.append(card)
    }
    return wrap.childNodes.length ? wrap : null
  }

  // A reply's notice (widget-chat.js rendererNotice: { id, kind, text,
  // label }): one quiet line, and a button when there is a label. The
  // button sends main the message's id; main does the rest.
  function noticeNode (notice, doc, { onAction = () => {} } = {}) {
    if (!notice || typeof notice.text !== 'string' || !notice.text) return null
    if (Array.isArray(notice.actions)) return recoveryNode(notice, doc, onAction)
    const row = doc.createElement('div')
    row.className = 'msg-notice'
    row.setAttribute('role', 'note')
    const words = doc.createElement('span')
    words.className = 'notice-text'
    words.textContent = notice.text
    row.append(words)
    if (typeof notice.label === 'string' && notice.label && typeof notice.id === 'string') {
      const button = doc.createElement('button')
      button.type = 'button'
      button.className = 'notice-action'
      button.textContent = notice.label
      button.addEventListener('click', (event) => { event.stopPropagation(); onAction(notice.id) })
      row.append(button)
    }
    return row
  }

  // The recovery card (batch 2108 C1/C4): what went wrong in plain words,
  // "Configure My AI answered this one.", and the buttons that apply —
  // text-style, bold, like the one-line notice's. A click disables them
  // until main answers; a failure shows in the same row. onAction(messageId,
  // actionId) → Promise<{ ok, error? }>.
  function recoveryNode (notice, doc, onAction) {
    const box = doc.createElement('div')
    box.className = `msg-notice is-recovery${notice.compact ? ' is-compact' : ''}`
    box.setAttribute('role', 'group')
    box.setAttribute('aria-label', 'Provider problem')
    const copy = doc.createElement('div')
    copy.className = 'notice-copy'
    copy.setAttribute('aria-live', 'polite')
    const text = doc.createElement('span')
    text.className = 'notice-text'
    // A repeat (compact) is the server's one line, note included.
    text.textContent = notice.text
    copy.append(text)
    if (notice.note && !notice.compact) {
      const note = doc.createElement('span')
      note.className = 'notice-note'
      note.textContent = notice.note
      copy.append(note)
    }
    box.append(copy)
    const actions = notice.actions.filter((a) => a && typeof a.id === 'string' && typeof a.label === 'string' && a.label).slice(0, 3)
    if (!actions.length || typeof notice.id !== 'string') return box
    const row = doc.createElement('div')
    row.className = 'notice-actions'
    const error = doc.createElement('span')
    error.className = 'notice-error'
    error.setAttribute('role', 'alert')
    error.hidden = true
    const buttons = actions.map((a) => {
      const b = doc.createElement('button')
      b.type = 'button'
      b.className = `notice-action${a.primary ? ' is-primary' : ''}`
      b.dataset.actionId = a.id
      b.textContent = a.label
      b.addEventListener('click', async (event) => {
        event.stopPropagation()
        if (buttons.some((x) => x.disabled)) return
        for (const x of buttons) x.disabled = true
        error.hidden = true
        let result = null
        try { result = await onAction(notice.id, a.id) } catch {}
        for (const x of buttons) x.disabled = false
        if (result && result.ok === false && result.error) {
          error.textContent = result.error
          error.hidden = false
        }
      })
      return b
    })
    row.append(...buttons, error)
    box.append(row)
    return box
  }

  return { validActions, rendererActions, actionNodes, noticeNode, actionUrl, STATES, MAX_ACTIONS }
})
