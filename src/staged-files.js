'use strict'

// Files staged for the next message, held in main per chat (the island's
// Manager, a dock seat's bot): picked with "Attach file", dropped or pasted
// into the composer. The bytes stay here; a renderer only ever sees each
// file's id, name, size, type and (for a picture) a small data: thumbnail.
// They go up with the message as multipart `files[]` (widget-chat.js
// composeFrom) — never as a local path in the text.
//
// Pure, with the thumbnailer injected (main passes one made with
// nativeImage), so it is unit-tested without Electron
// (test/staged-files.test.js).

const { LIMITS, admit, baseName, mimeFor, isImage } = require('./chat-attachments')

const MAX_KEYS = 50
const THUMB_MAX_BYTES = 20 * 1024 * 1024

function createStagedFiles ({ thumbnail = null } = {}) {
  const staged = new Map() // key -> [{ id, name, mime, size, bytes, preview }]
  const refusals = new Map() // key -> [{ name, reason }] from the last add
  let seq = 0

  const listOf = (key) => staged.get(key) || []

  function preview (bytes, mime) {
    if (!thumbnail || !isImage(mime) || bytes.length > THUMB_MAX_BYTES) return null
    try {
      const url = thumbnail(bytes, mime)
      return typeof url === 'string' && /^data:image\/(png|jpeg);base64,/.test(url) ? url : null
    } catch {
      return null
    }
  }

  // inputs: [{ name, type, data (Buffer | Uint8Array) | null, size? }] — a
  // file with no data was over the limit in the page and is refused here.
  // Returns the refusals ([{ name, reason }]), also kept for view().
  function add (key, inputs, limits = LIMITS) {
    if (typeof key !== 'string' || !key) return []
    const files = (Array.isArray(inputs) ? inputs : []).slice(0, 50).map((f) => {
      const data = f && f.data instanceof Uint8Array ? Buffer.from(f.data.buffer, f.data.byteOffset, f.data.byteLength) : null
      const size = data ? data.length : Math.trunc(Number(f && f.size)) || 0
      return { name: baseName(f && f.name), type: f && f.type, size, data }
    })
    const { accepted, refusals: refused } = admit(listOf(key), files, limits)
    const list = [...listOf(key)]
    for (const f of accepted) {
      if (!f.data) { refused.push({ name: f.name, reason: `${f.name} couldn’t be read.` }); continue }
      const mime = mimeFor(f.name, f.type)
      list.push({ id: `f${++seq}`, name: f.name, mime, size: f.size, bytes: f.data, preview: preview(f.data, mime) })
    }
    if (!staged.has(key) && staged.size >= MAX_KEYS) staged.delete(staged.keys().next().value)
    staged.set(key, list)
    refusals.set(key, refused)
    return refused
  }

  // Refusals from outside (the server's message, a file that can't be read).
  function refuse (key, items) {
    refusals.set(key, (Array.isArray(items) ? items : []).filter((r) => r && typeof r.reason === 'string').map((r) => ({ name: baseName(r.name), reason: r.reason.slice(0, 300) })))
  }

  function remove (key, id) {
    const list = listOf(key)
    const next = list.filter((f) => f.id !== id)
    if (next.length === list.length) return false
    staged.set(key, next)
    refusals.delete(key)
    return true
  }

  function clear (key) {
    staged.delete(key)
    refusals.delete(key)
  }

  // What a renderer may see.
  const view = (key) => ({
    files: listOf(key).map((f) => ({ id: f.id, name: f.name, size: f.size, mime: f.mime, preview: f.preview })),
    refusals: refusals.get(key) || [],
  })

  // What goes up with the message.
  const uploads = (key) => listOf(key).map((f) => ({ name: f.name, mime: f.mime, bytes: f.bytes }))

  return { add, refuse, remove, clear, view, uploads, has: (key) => listOf(key).length > 0, count: (key) => listOf(key).length }
}

// A thumbnailer made with Electron's nativeImage: a picture at most 96px
// tall, as a PNG data: URL; null for what it can't read.
function nativeThumbnail (nativeImage) {
  if (!nativeImage || typeof nativeImage.createFromBuffer !== 'function') return null
  return (bytes) => {
    const image = nativeImage.createFromBuffer(Buffer.from(bytes))
    if (!image || image.isEmpty()) return null
    const { height } = image.getSize()
    return (height > 96 ? image.resize({ height: 96, quality: 'good' }) : image).toDataURL()
  }
}

module.exports = { createStagedFiles, nativeThumbnail }
