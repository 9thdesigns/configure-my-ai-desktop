// Attachments in the island and quick chat: the limits, what a staged file
// may be, and how a message's attachments and the composer's tray are drawn.
//
//   * A message's attachments (the server's, widget-chat.js keeps only URLs
//     on our origin): a picture is a thumbnail, click to open it; anything
//     else is a card with its icon, file name and size. Never a local path.
//   * The tray: what is staged for the next message (picked with "Attach
//     file", dropped or pasted), each with a remove button, and the reason
//     for any file that was turned away, inline.
//   * Limits: FileLimits on the server — 5 files per message, 20 MB each —
//     unless widget.json says otherwise (chat_attachment_limits).
//
// Pure apart from the two node builders, which take the page's document.
// Loaded by the widget and island pages (window.ChatAttachments), and by
// node: main stages files with admit() (staged-files.js), and
// test/chat-attachments.test.js.

(function (root, factory) {
  const api = factory()
  if (typeof module === 'object' && module.exports) module.exports = api
  else root.ChatAttachments = api
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict'

  const MB = 1024 * 1024
  const LIMITS = Object.freeze({ maxFiles: 5, maxFileBytes: 20 * MB })
  // The server's own ceilings, so a bad widget.json can't raise them.
  const HARD = Object.freeze({ maxFiles: 10, maxFileBytes: 100 * MB })
  // Pictures drawn as thumbnails; anything else is a file card (SVG too: it
  // is never drawn inline).
  const IMAGE_TYPES = Object.freeze(['image/png', 'image/jpeg', 'image/gif', 'image/webp'])
  const MAX_NAME = 200

  const EXT_TYPES = Object.freeze({
    png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
    heic: 'image/heic', heif: 'image/heif', svg: 'image/svg+xml', pdf: 'application/pdf',
    txt: 'text/plain', md: 'text/markdown', csv: 'text/csv', tsv: 'text/tab-separated-values', json: 'application/json',
    doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    ppt: 'application/vnd.ms-powerpoint', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    zip: 'application/zip', mp4: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', mp3: 'audio/mpeg', m4a: 'audio/mp4', wav: 'audio/wav',
    html: 'text/html', js: 'text/javascript', ts: 'text/plain', py: 'text/x-python', rb: 'text/x-ruby',
  })

  function limitsFrom (input) {
    const n = (value, fallback, max) => {
      const v = Math.trunc(Number(value))
      return Number.isFinite(v) && v > 0 ? Math.min(v, max) : fallback
    }
    if (!input || typeof input !== 'object') return LIMITS
    return { maxFiles: n(input.max_files, LIMITS.maxFiles, HARD.maxFiles), maxFileBytes: n(input.max_file_bytes, LIMITS.maxFileBytes, HARD.maxFileBytes) }
  }

  // The file's name only: never a folder, never a control character.
  function baseName (value) {
    // eslint-disable-next-line no-control-regex
    const name = String(value || '').split(/[\\/]/).pop().replace(/[\u0000-\u001f\u007f]/g, '').trim()
    return (name.length <= MAX_NAME ? name : `${name.slice(0, MAX_NAME - 1)}…`) || 'file'
  }

  const extOf = (name) => (/\.([A-Za-z0-9]{1,8})$/.exec(String(name || '')) || [])[1]?.toLowerCase() || ''

  // A content type for the upload: the one given when it is a plain type,
  // else by extension, else octet-stream. (The server reads the bytes.)
  function mimeFor (name, given) {
    const g = typeof given === 'string' ? given.trim().toLowerCase() : ''
    if (/^[a-z]+\/[a-z0-9.+-]{1,100}$/.test(g)) return g
    return EXT_TYPES[extOf(name)] || 'application/octet-stream'
  }

  const isImage = (mime) => IMAGE_TYPES.includes(String(mime || '').toLowerCase())

  function formatSize (bytes) {
    const b = Math.max(0, Math.trunc(Number(bytes)) || 0)
    if (b < 1024) return `${b} B`
    if (b < MB) return `${Math.round(b / 1024)} KB`
    const mb = b / MB
    return `${mb < 10 ? mb.toFixed(1).replace(/\.0$/, '') : Math.round(mb)} MB`
  }

  // Which of `incoming` ([{ name, size }]) may join `staged` (the count so
  // far, or the list): { accepted, refusals: [{ name, reason }] }, in order.
  function admit (staged, incoming, limits = LIMITS) {
    let count = Array.isArray(staged) ? staged.length : Math.max(0, Math.trunc(Number(staged)) || 0)
    const accepted = []
    const refusals = []
    for (const file of Array.isArray(incoming) ? incoming : []) {
      const name = baseName(file && file.name)
      const size = Math.trunc(Number(file && file.size))
      if (!Number.isFinite(size) || size <= 0) refusals.push({ name, reason: `${name} is empty.` })
      else if (size > limits.maxFileBytes) refusals.push({ name, reason: `${name} is over the ${formatSize(limits.maxFileBytes)} limit.` })
      else if (count >= limits.maxFiles) refusals.push({ name, reason: `${name} wasn’t added: ${limits.maxFiles} files per message.` })
      else { accepted.push(file); count++ }
    }
    return { accepted, refusals }
  }

  // A short label for the file's kind, shown on its card's icon.
  function typeLabel (name, mime) {
    const ext = extOf(name)
    if (ext) return ext.slice(0, 4).toUpperCase()
    const m = String(mime || '')
    if (m.startsWith('image/')) return 'IMG'
    if (m.startsWith('video/')) return 'VID'
    if (m.startsWith('audio/')) return 'AUD'
    return 'FILE'
  }

  // --- Drawing -------------------------------------------------------------------

  const https = (url) => typeof url === 'string' && /^https:\/\//.test(url)
  const dataImage = (url) => typeof url === 'string' && /^data:image\/(png|jpeg|gif|webp);base64,[A-Za-z0-9+/=]+$/.test(url)

  // A message's attachments: [{ kind, mime, name, size, url, preview? }] →
  // a wrapping row of thumbnails and cards. `onOpen(url)` opens one.
  // `preview` is a staged file's data: thumbnail (the optimistic bubble).
  function attachmentNodes (list, doc, { onOpen = null } = {}) {
    const items = Array.isArray(list) ? list : []
    if (!items.length) return null
    const el = (tag, className, text) => {
      const node = doc.createElement(tag)
      if (className) node.className = className
      if (text !== undefined) node.textContent = text
      return node
    }
    const row = el('div', 'msg-attachments')
    for (const a of items) {
      if (!a || typeof a !== 'object') continue
      const name = baseName(a.name || (a.kind === 'screenshot' ? 'Screenshot' : 'file'))
      const mime = a.mime || a.content_type || ''
      const src = https(a.url) ? a.url : dataImage(a.preview) ? a.preview : null
      const openable = https(a.url) && typeof onOpen === 'function'
      const node = el(openable ? 'button' : 'div', '')
      if (openable) {
        node.type = 'button'
        node.addEventListener('click', (event) => { event.stopPropagation(); onOpen(a.url) })
      }
      if ((a.kind === 'screenshot' || a.kind === 'image' || isImage(mime)) && src) {
        node.className = 'att-thumb'
        node.setAttribute('aria-label', openable ? `Open ${name}` : name)
        const img = el('img')
        img.alt = name
        img.src = src
        img.loading = 'lazy'
        img.decoding = 'async'
        // An expired or unreadable picture becomes its card.
        img.addEventListener('error', () => {
          node.className = 'att-card'
          node.replaceChildren(el('span', 'att-icon', typeLabel(name, mime)), el('span', 'att-name', name))
        })
        node.append(img)
      } else {
        node.className = 'att-card'
        node.setAttribute('aria-label', openable ? `Open ${name}` : name)
        const meta = el('span', 'att-meta')
        meta.append(el('span', 'att-name', name))
        if (a.size) meta.append(el('span', 'att-size', formatSize(a.size)))
        node.append(el('span', 'att-icon', typeLabel(name, mime)), meta)
      }
      node.title = name
      row.append(node)
    }
    return row.childNodes.length ? row : null
  }

  // The composer's tray: staged files ([{ id, name, size, mime, preview }])
  // with a remove button each, then the refusals ([{ reason }]).
  function trayNodes (files, refusals, doc, { onRemove = null } = {}) {
    const el = (tag, className, text) => {
      const node = doc.createElement(tag)
      if (className) node.className = className
      if (text !== undefined) node.textContent = text
      return node
    }
    const nodes = []
    for (const f of Array.isArray(files) ? files : []) {
      const name = baseName(f.name)
      const chip = el('div', 'tray-item')
      chip.title = name
      if (dataImage(f.preview)) {
        const img = el('img', 'tray-thumb')
        img.alt = ''
        img.src = f.preview
        chip.append(img)
      } else {
        chip.append(el('span', 'att-icon', typeLabel(name, f.mime)))
      }
      const meta = el('span', 'att-meta')
      meta.append(el('span', 'att-name', name), el('span', 'att-size', formatSize(f.size)))
      chip.append(meta)
      if (typeof onRemove === 'function') {
        const x = el('button', 'tray-x', '×')
        x.type = 'button'
        x.setAttribute('aria-label', `Remove ${name}`)
        x.addEventListener('click', (event) => { event.stopPropagation(); onRemove(f.id) })
        chip.append(x)
      }
      nodes.push(chip)
    }
    for (const r of Array.isArray(refusals) ? refusals : []) {
      if (r && typeof r.reason === 'string') {
        const line = el('div', 'tray-refusal', r.reason)
        line.setAttribute('role', 'alert')
        nodes.push(line)
      }
    }
    return nodes
  }

  // A pasted screenshot often has no filename: the web's name for it
  // (configure-my-ai lib/file_drop.js namePasted, Grok parity P10),
  // "pasted-2026-12-14T09-50-11.png".
  function pastedName (type, date = new Date()) {
    const ext = (type && String(type).split('/')[1]) || 'png'
    return `pasted-${date.toISOString().replace(/[:.]/g, '-').slice(0, 19)}.${ext}`
  }

  // The files on a paste (screenshots and copied files arrive as file
  // items, not text); [] for plain text, which the field keeps.
  function pastedFiles (clipboardData) {
    const items = clipboardData && clipboardData.items
    if (items && items.length) return Array.from(items).filter((i) => i.kind === 'file').map((i) => i.getAsFile()).filter(Boolean)
    return Array.from((clipboardData && clipboardData.files) || [])
  }

  // Files from a drop or a paste, read in the page: [{ name, type, data
  // (Uint8Array) }], with the ones over the size limit named but not read.
  async function readFiles (fileList, limits = LIMITS) {
    const out = []
    for (const file of Array.from(fileList || [])) {
      if (!file || typeof file.arrayBuffer !== 'function') continue
      const name = file.name || pastedName(file.type)
      if (file.size > limits.maxFileBytes || file.size <= 0) { out.push({ name, type: file.type, size: file.size, data: null }); continue }
      out.push({ name, type: file.type, size: file.size, data: new Uint8Array(await file.arrayBuffer()) })
    }
    return out
  }

  return { LIMITS, IMAGE_TYPES, limitsFrom, baseName, mimeFor, isImage, formatSize, admit, typeLabel, attachmentNodes, trayNodes, readFiles, pastedName, pastedFiles }
})
