// "Interrupted before it finished", with Resume, in the island and quick chat.
//
// A newer server lists, on a conversation, the work the Manager handed off
// that stopped before it finished: its time ran out, or its worker died
// mid-run (docs/desktop-widget.md in the Rails app, `interrupted`):
//
//   interrupted: [{ id, title, worker, summary, finished_at, resume_url }]
//
// newest first, at most 5. Resume is POST resume_url, this seat's own
// /desktop/widget/bots/:id/pieces/:piece_id/resume: 200 is the fresh
// conversation (outcome "resumed"), 422 is { error, code, conversation }.
// An older server leaves the key out, and nothing is drawn.
//
//   validInterrupted(list, { isAppUrl }) → main: what may be drawn, with the
//                                          path to POST ({ id, title, worker,
//                                          summary, finished_at, path })
//   rendererInterrupted(list)            → the same without the path: a page
//                                          only ever sends back an id
//   resumePath(url, { isAppUrl, pieceId }) → the path, or null
//   interruptedNodes(items, document, { onResume, busyId }) → the rows
//
// Loaded by the widget and island pages (window.ChatInterrupted) and by
// node (widget-chat.js, island-composer.js; test/chat-interrupted.test.js).

(function (root, factory) {
  const api = factory()
  if (typeof module === 'object' && module.exports) module.exports = api
  else root.ChatInterrupted = api
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict'

  const MAX_ITEMS = 5
  const MAX_TITLE = 120
  const MAX_WORKER = 60
  const MAX_SUMMARY = 200
  const MAX_URL = 2048
  const ID = /^[A-Za-z0-9_-]{1,64}$/
  // The only thing Resume may POST to.
  const RESUME_PATH = /^\/desktop\/widget\/bots\/([A-Za-z0-9_-]{1,64})\/pieces\/([A-Za-z0-9_-]{1,64})\/resume$/

  const text = (value, max) => {
    if (typeof value !== 'string') return ''
    // eslint-disable-next-line no-control-regex
    const s = value.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim()
    return s.length <= max ? s : `${s.slice(0, max - 1)}…`
  }
  const validId = (value) => {
    if (typeof value === 'number') return Number.isSafeInteger(value) && value > 0 ? String(value) : null
    return typeof value === 'string' && ID.test(value) ? value : null
  }
  const validTime = (value) => (typeof value === 'string' && value.length <= 40 && !Number.isNaN(Date.parse(value)) ? value : null)

  // resume_url as a path on our own app for this very piece, else null: no
  // query, no fragment, no credentials, nothing but the one endpoint.
  function resumePath (value, { isAppUrl = () => false, pieceId = null } = {}) {
    if (typeof value !== 'string' || !value || value.length > MAX_URL || !isAppUrl(value)) return null
    let url
    try { url = new URL(value) } catch { return null }
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) return null
    const m = RESUME_PATH.exec(url.pathname)
    if (!m || (pieceId !== null && m[2] !== pieceId)) return null
    return url.pathname
  }

  function validInterrupted (list, { isAppUrl = () => false } = {}) {
    if (!Array.isArray(list)) return []
    const out = []
    const seen = new Set()
    for (const item of list.slice(0, 20)) {
      if (out.length >= MAX_ITEMS) break
      if (!item || typeof item !== 'object') continue
      const id = validId(item.id)
      const title = text(item.title, MAX_TITLE)
      if (!id || seen.has(id) || !title) continue
      const path = resumePath(item.resume_url, { isAppUrl, pieceId: id })
      if (!path) continue
      seen.add(id)
      out.push({
        id,
        title,
        worker: text(item.worker, MAX_WORKER) || null,
        summary: text(item.summary, MAX_SUMMARY) || null,
        finished_at: validTime(item.finished_at),
        path,
      })
    }
    return out
  }

  const rendererInterrupted = (list) => (Array.isArray(list) ? list.map((i) => ({ id: i.id, title: i.title, worker: i.worker, summary: i.summary, finished_at: i.finished_at })) : [])

  // The rows: "Interrupted before it finished · <title>", who it was with and
  // what it got to on a second line, and Resume. Text nodes only.
  function interruptedNodes (items, document, { onResume = () => {}, busyId = null } = {}) {
    const list = document.createElement('div')
    list.className = 'chat-interrupted'
    list.setAttribute('role', 'list')
    list.setAttribute('aria-label', 'Interrupted work')
    for (const item of Array.isArray(items) ? items : []) {
      const row = document.createElement('div')
      row.className = 'chat-interrupted__row'
      row.setAttribute('role', 'listitem')
      row.dataset.pieceId = item.id
      const copy = document.createElement('div')
      copy.className = 'chat-interrupted__copy'
      const line = document.createElement('div')
      line.className = 'chat-interrupted__line'
      const lead = document.createElement('span')
      lead.className = 'chat-interrupted__lead'
      lead.textContent = 'Interrupted before it finished'
      // Read as one line ("Interrupted before it finished · <title>"); drawn
      // as a small label over the title, which may wrap to two lines.
      const sep = document.createElement('span')
      sep.className = 'chat-interrupted__sep'
      sep.textContent = ' · '
      const title = document.createElement('span')
      title.className = 'chat-interrupted__title'
      title.textContent = item.title
      line.append(lead, sep, title)
      copy.append(line)
      const sub = [item.worker, item.summary].filter(Boolean).join(' — ')
      if (sub) {
        const detail = document.createElement('div')
        detail.className = 'chat-interrupted__detail'
        detail.textContent = sub
        copy.append(detail)
      }
      const resume = document.createElement('button')
      resume.type = 'button'
      resume.className = 'btn chat-interrupted__resume'
      resume.dataset.role = 'resume'
      resume.textContent = busyId === item.id ? 'Resuming…' : 'Resume'
      resume.disabled = busyId !== null
      resume.setAttribute('aria-label', `Resume ${item.title}`)
      resume.addEventListener('click', () => onResume(item.id))
      row.append(copy, resume)
      list.append(row)
    }
    return list
  }

  return { validInterrupted, rendererInterrupted, resumePath, interruptedNodes, MAX_ITEMS, RESUME_PATH }
})
