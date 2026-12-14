// The card under a link in a bubble, for the island and quick chat: the
// web's link previews (configure-my-ai link_preview_controller.js and
// link_previews.css) drawn from the same server answer.
//
//   previewUrls(text)          — the outside pages a message links to, in
//                                reading order, at most 3, by the web's rules
//   normalize(answer, url)     — the server's JSON as a card or chip, or null
//   createLinkPreviews({ fetch, doc, onLink, onChange }) → { attach(node, text, { settled, side }) }
//
// Which links: http(s) links in the words as chat-markdown.js reads them
// (bare URLs, <url> and [label](url)); never inside a code block or inline
// code; never our own (configuremyai.com and its subdomains, *.herokuapp.com
// review apps), a file, mailto, an IP address, localhost or a private TLD, a
// URL with credentials, or a port other than 80/443. De-duplicated with the
// #fragment dropped.
//
// When: only once the message has finished (settled) and gone quiet for a
// moment, and only below the bubble, outside it — the words never move or
// re-wrap. Every card of a
// message waits for the others, so they arrive together, in order, with one
// 150 ms opacity fade (none with reduced motion). A message drawn again
// (the island rebuilds its lines, the dock repaints a bubble) gets its
// cards back at once from the page-lifetime cache, with no fetch or fade.
//
// What: { kind: "card" } is the card (favicon, site · domain, title,
// description, thumbnail); { kind: "chip" } the compact domain chip; an
// answer with no kind (an older server) is a card. 204 draws nothing, and
// so does an error: 429, 5xx and no answer at all are retried on a later
// draw, never cached. Failures are silent.
//
// Safe by construction, like chat-markdown.js: nodes only, text by
// textContent; images only from https:/http: URLs, without a referrer; the
// card opens through the shell (onLink), the page never navigates.
//
// Loaded by widget.html and island.html (window.LinkPreviews) and by node
// (test/link-previews.test.js).

(function (root, factory) {
  const md = typeof module === 'object' && module.exports ? require('./chat-markdown') : root.ChatMarkdown
  const api = factory(md)
  if (typeof module === 'object' && module.exports) module.exports = api
  else root.LinkPreviews = api
})(typeof self !== 'undefined' ? self : this, function (md) {
  'use strict'

  const MAX_CARDS = 3
  const SETTLE_MS = 600
  const RETRY_MS = 30_000
  const PATH_MAX = 48

  const FILE_PATH = /\.(?:png|jpe?g|gif|webp|avif|svg|ico|bmp|heic|mp4|mov|webm|m4v|mp3|wav|m4a|ogg|pdf|zip|gz|tgz|dmg|exe|pkg|apk|csv|xlsx?|docx?|pptx?)$/i
  const PRIVATE_TLD = /(?:^|\.)(?:localhost|local|internal|lan|home|corp|test|invalid|example|intranet|private)$/
  const OWN_HOST = /(?:^|\.)(?:configuremyai\.com|herokuapp\.com)$/

  // The URL to preview for an href (fragment dropped), or null.
  function previewable (href) {
    let u
    try { u = new URL(String(href || '')) } catch { return null }
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null
    if (u.username || u.password) return null
    if (u.port && u.port !== '80' && u.port !== '443') return null
    const host = u.hostname.toLowerCase().replace(/\.$/, '')
    if (!host.includes('.') || host.includes(':') || host.startsWith('[')) return null
    if (/^\d+\.\d+\.\d+\.\d+$/.test(host) || /^\d+$/.test(host.replace(/\./g, ''))) return null
    if (PRIVATE_TLD.test(host) || OWN_HOST.test(host)) return null
    if (FILE_PATH.test(u.pathname)) return null
    u.hash = ''
    return u.href
  }

  // Every link href in inline spans, in order. Inline code is its own span
  // kind, so a URL inside backticks is never a link here.
  function spanLinks (spans, out) {
    for (const n of spans) {
      if (n.t === 'link') out.push(n.href)
      else if (n.c) spanLinks(n.c, out)
    }
    return out
  }

  function blockLinks (blocks, out) {
    for (const b of blocks) {
      if (b.type === 'code' || b.type === 'hr') continue
      if (b.type === 'p' || b.type === 'h') spanLinks(md.inline(b.text), out)
      else if (b.type === 'quote') blockLinks(b.blocks, out)
      else if (b.type === 'ul' || b.type === 'ol') for (const item of b.items) spanLinks(md.inline(item.text), out)
      else if (b.type === 'table') for (const row of [b.head, ...b.rows]) for (const cell of row) spanLinks(md.inline(cell), out)
    }
    return out
  }

  // The pages a message's text links to, in reading order, at most `max`.
  function previewUrls (text, { max = MAX_CARDS } = {}) {
    if (!md || !text || !/https?:\/\//i.test(String(text))) return []
    const seen = []
    for (const href of blockLinks(md.parse(String(text)), [])) {
      const url = previewable(href)
      if (url && !seen.includes(url)) seen.push(url)
      if (seen.length >= max) break
    }
    return seen
  }

  const str = (value, max) => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '')
  const httpUrl = (value) => {
    const s = str(value, 2048)
    if (!s) return ''
    try {
      const u = new URL(s)
      return u.protocol === 'https:' || u.protocol === 'http:' ? u.href : ''
    } catch { return '' }
  }
  const hostOf = (url) => { try { return new URL(url).hostname.replace(/^www\./i, '') } catch { return '' } }

  // The path for a chip: "/a/b?c", shortened to 48 characters.
  function shortPath (url) {
    let p = ''
    try { const u = new URL(url); p = (u.pathname === '/' ? '' : u.pathname) + u.search } catch {}
    return p.length > PATH_MAX ? p.slice(0, PATH_MAX - 1) + '…' : p
  }

  // The server's answer for `url` as { kind: 'card' | 'chip', … }, or null
  // for nothing to draw. The link is always the URL the message gave.
  function normalize (answer, url) {
    if (!answer || typeof answer !== 'object') return null
    const domain = str(answer.domain, 255) || hostOf(url)
    if (!domain) return null
    const favicon = httpUrl(answer.favicon)
    if (answer.kind === 'chip') {
      const path = typeof answer.path === 'string' ? str(answer.path, 512) : shortPath(url)
      return { kind: 'chip', url, domain, path: path.length > PATH_MAX ? path.slice(0, PATH_MAX - 1) + '…' : path, favicon }
    }
    const title = str(answer.title, 300)
    const description = str(answer.description, 600)
    if (!title && !description) return { kind: 'chip', url, domain, path: shortPath(url), favicon }
    return { kind: 'card', url, domain, site_name: str(answer.site_name, 120), title: title || domain, description, image: httpUrl(answer.image), favicon }
  }

  // --- Drawing -----------------------------------------------------------------

  function cardNode (preview, doc, { onLink = null, instant = false } = {}) {
    const el = (tag, className, text) => {
      const node = doc.createElement(tag)
      if (className) node.className = className
      if (text != null) node.textContent = text
      return node
    }
    // An <img> that takes itself out when it fails, so a broken picture
    // never leaves a box behind.
    const image = (src, className, onBroken) => {
      const img = el('img', className)
      img.alt = ''
      img.decoding = 'async'
      img.referrerPolicy = 'no-referrer'
      img.addEventListener('error', () => { img.remove(); if (onBroken) onBroken() }, { once: true })
      img.src = src
      return img
    }
    const chip = preview.kind === 'chip'
    const a = el('a', `link-preview${chip ? ' link-preview--chip' : ''}${instant ? ' is-in link-preview--instant' : ''}`)
    a.setAttribute('href', preview.url)
    a.setAttribute('rel', 'noopener noreferrer')
    a.setAttribute('title', preview.url)
    a.addEventListener('click', (event) => {
      event.preventDefault()
      event.stopPropagation()
      if (onLink) onLink(preview.url)
    })
    if (chip) {
      a.setAttribute('aria-label', `${preview.domain}${preview.path}`)
      if (preview.favicon) a.append(image(preview.favicon, 'link-preview__fav'))
      a.append(el('span', 'link-preview__domain', preview.domain))
      if (preview.path) a.append(el('span', 'link-preview__path', preview.path))
      return a
    }
    const body = el('span', 'link-preview__body')
    const meta = el('span', 'link-preview__meta')
    if (preview.favicon) meta.append(image(preview.favicon, 'link-preview__fav'))
    const site = preview.site_name && preview.site_name.toLowerCase() !== preview.domain.toLowerCase() ? `${preview.site_name} · ${preview.domain}` : preview.domain
    meta.append(el('span', 'link-preview__site', site))
    body.append(meta, el('span', 'link-preview__title', preview.title))
    if (preview.description) body.append(el('span', 'link-preview__desc', preview.description))
    a.append(body)
    if (preview.image) {
      a.classList.add('link-preview--has-image')
      a.append(image(preview.image, 'link-preview__thumb', () => a.classList.remove('link-preview--has-image')))
    }
    return a
  }

  // --- The cache and the bubbles ----------------------------------------------

  //   fetch(url) → Promise<{ status: 200, data } | { status: 204 } | null>
  //     (null: no answer worth keeping — 429, 5xx, offline; tried again later)
  //   onLink(url)  — a card was clicked
  //   onChange(node) — cards were drawn into a bubble after it was painted
  function createLinkPreviews ({ fetch, doc, onLink = null, onChange = null, settleMs = SETTLE_MS, clock = Date.now, setTimer = (fn, ms) => setTimeout(fn, ms), frame = null } = {}) {
    const answers = new Map() // url -> preview | null (nothing to draw)
    const pending = new Map() // url -> Promise
    const due = new Set() // urls waiting out the settle delay
    const missed = new Map() // url -> when its last fetch got no answer (tried again on a later draw)
    const records = new Map() // node -> { urls, key, side, drawn }
    const boxes = new WeakMap() // bubble -> its cards (the element right after it)
    const raf = frame || ((fn) => (typeof requestAnimationFrame === 'function' ? requestAnimationFrame(fn) : setTimer(fn, 16)))

    const known = (urls) => urls.every((url) => answers.has(url) || (missed.has(url) && !pending.has(url) && !due.has(url)))

    // A bubble's cards sit right after it, outside it, so the bubble keeps
    // its width and its words never re-wrap. One left behind by a bubble
    // that moved is taken out.
    function boxOf (node) {
      const box = boxes.get(node)
      if (!box) return null
      if (box.isConnected && box.previousElementSibling === node) return box
      box.remove()
      boxes.delete(node)
      return null
    }
    function removeBox (node) {
      const box = boxOf(node)
      if (box) box.remove()
      boxes.delete(node)
    }

    function draw (node, rec, instant) {
      if (!node.parentNode) return false
      const old = boxOf(node)
      const previews = rec.urls.map((url) => answers.get(url)).filter(Boolean)
      rec.drawn = true
      if (!previews.length) { removeBox(node); return false }
      const box = doc.createElement(node.tagName === 'LI' ? 'li' : 'div')
      box.className = `link-previews link-previews--${rec.side === 'user' ? 'person' : 'reply'}`
      box.setAttribute('aria-label', 'Link previews')
      // The dock's list keeps a row's cards with the row (widget-view.js).
      if (node.dataset && node.dataset.key) box.dataset.previewFor = node.dataset.key
      for (const p of previews) box.append(cardNode(p, doc, { onLink, instant }))
      if (old) old.replaceWith(box)
      else node.after(box)
      boxes.set(node, box)
      if (!instant) raf(() => { for (const card of box.children) card.classList.add('is-in') })
      return true
    }

    // Draw into every bubble still on screen whose links are all answered.
    function flush () {
      for (const [node, rec] of records) {
        if (!node.isConnected) { records.delete(node); continue }
        if (rec.drawn || !known(rec.urls)) continue
        if (draw(node, rec, false) && onChange) onChange(node)
      }
    }

    function load (url) {
      due.delete(url)
      if (answers.has(url) || pending.has(url)) return
      missed.delete(url)
      const job = Promise.resolve()
        .then(() => fetch(url))
        .catch(() => null)
        .then((res) => {
          pending.delete(url)
          if (res && res.status === 200) answers.set(url, normalize(res.data, url))
          else if (res && res.status === 204) answers.set(url, null)
          else missed.set(url, clock())
          flush()
        })
      pending.set(url, job)
    }

    // The cards for a bubble's text, right below it. `settled`: the
    // message is finished (not streaming, not still being written).
    // Call it once the bubble is in place (it needs a parent), after every
    // paint: it does nothing when the cards are already there.
    //   side: 'user' (the cards right-aligned) or 'assistant'
    function attach (node, text, { settled = true, side = 'assistant' } = {}) {
      if (!node) return
      const urls = settled ? previewUrls(text) : []
      const key = urls.join('\n')
      const rec = records.get(node)
      // No links, or a message still being written: no cards (a half-typed
      // URL is not a link, and nothing may move under the words yet).
      if (!urls.length) {
        records.delete(node)
        removeBox(node)
        return
      }
      // Already drawn for these links, and still there.
      if (rec && rec.key === key && rec.side === side && rec.drawn && (boxOf(node) || !rec.urls.some((u) => answers.get(u)))) return
      const next = { urls, key, side, drawn: false }
      records.set(node, next)
      // Everything known: back at once, no fade.
      if (known(urls)) draw(node, next, true)
      else removeBox(node)
      // Each link waits out the settle delay once, whatever happens to the
      // node meanwhile (the island draws its lines afresh on every change).
      // One that got no answer is tried again on a later draw, no sooner
      // than RETRY_MS after.
      const now = clock()
      const fresh = urls.filter((url) => !answers.has(url) && !pending.has(url) && !due.has(url) && !(missed.has(url) && now - missed.get(url) < RETRY_MS))
      if (!fresh.length) return
      for (const url of fresh) due.add(url)
      if (records.size > 200) for (const n of records.keys()) if (!n.isConnected) records.delete(n)
      setTimer(() => { for (const url of fresh) load(url) }, settleMs)
    }

    return { attach, answers, flush }
  }

  return { previewUrls, previewable, normalize, shortPath, cardNode, createLinkPreviews, MAX_CARDS }
})
