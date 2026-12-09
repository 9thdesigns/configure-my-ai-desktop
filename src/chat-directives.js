// The Manager's action tags, kept out of the island's and quick chat's
// bubbles. A reply can carry XML-style directives for the app, such as
//   <open_chat config="9th Coding System (7fbb822a-…)" summary="Confirm bot creation: Trading Bot" />
// A newer server takes them out and sends them as structured `actions`; an
// older one leaves them in the text. Either way no tag text is ever shown:
//
//   strip(text, { streaming })   → the text without any directive tag
//   extract(text, { streaming }) → { text, directives: [{ name, attrs }] }
//
// What counts as a tag: <name attr="…" … /> or <name …> or </name>, where
// the name starts with a letter and an opening "<" doesn't follow a letter
// or digit (so Vec<String> and a <= b stay). Unknown tags go too. Paired tags lose
// their tags and keep the words between them. Code is left alone: fenced
// blocks (``` or ~~~, one still open at the end too) and `inline code`.
// <https://…> autolinks and <a@b.com> aren't tags (the name grammar stops
// at "/" and "@").
//
// Streaming: a reply still being written can end partway through a tag
// ("… Trading Bot. <open_chat config=\"9th Cod"). With streaming: true an
// unclosed tag at the very end is held back until the rest arrives, so it
// never flashes up. Only a prefix of a well-formed tag is held, and at most
// MAX_HOLD characters of it.
//
// Pure. Loaded both by the widget and island pages (window.ChatDirectives)
// and by node (main's message validation; test/chat-directives.test.js).

(function (root, factory) {
  const api = factory()
  if (typeof module === 'object' && module.exports) module.exports = api
  else root.ChatDirectives = api
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict'

  const MAX_HOLD = 2000
  const NAME = '[A-Za-z][\\w.:-]*'
  const VALUE = '(?:"[^"]*"|\'[^\']*\'|[^\\s"\'<>=`]+)'
  const ATTR = `\\s+[\\w.:-]+(?:\\s*=\\s*${VALUE})?`
  // A whole tag: opening (maybe self-closing) or closing.
  const TAG = new RegExp(`(?<![A-Za-z0-9])<(${NAME})((?:${ATTR})*)\\s*(\\/?)>|<\\/(${NAME})\\s*>`, 'g')
  // The start of one, cut off at the end of the text (streaming).
  const PARTIAL_VALUE = '(?:"[^"]*|\'[^\']*|[^\\s"\'<>=`]*)'
  const PARTIAL = new RegExp(`^(?:<\\/?|<\\/${NAME}\\s*|<${NAME}(?:${ATTR})*(?:\\s+[\\w.:-]*(?:\\s*=\\s*${PARTIAL_VALUE}?)?)?\\s*\\/?)$`)
  const ATTR_ONE = /([\w.:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>=`]+)))?/g
  const FENCE = /^ {0,3}(`{3,}|~{3,})/

  const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", '#39': "'" }
  const decode = (s) => s.replace(/&(amp|lt|gt|quot|apos|#39);/g, (_, e) => ENTITIES[e])

  function parseAttrs (source) {
    const attrs = {}
    ATTR_ONE.lastIndex = 0
    let m
    while ((m = ATTR_ONE.exec(source))) {
      const key = m[1]
      if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue
      const value = m[2] ?? m[3] ?? m[4]
      attrs[key] = value === undefined ? true : decode(value)
    }
    return attrs
  }

  // The text as runs of prose and code: [{ code, text }]. Fences by line
  // (as chat-markdown.js reads them), then `spans` inside the prose.
  function segments (input) {
    const out = []
    const push = (code, text) => {
      if (!text) return
      const last = out[out.length - 1]
      if (last && last.code === code) last.text += text
      else out.push({ code, text })
    }
    const lines = input.split(/(?<=\n)/)
    let prose = ''
    let i = 0
    while (i < lines.length) {
      const m = FENCE.exec(lines[i])
      if (!m) { prose += lines[i++]; continue }
      pushProse(prose)
      prose = ''
      const marker = m[1]
      const close = new RegExp(`^ {0,3}${marker[0] === '`' ? '`' : '~'}{${marker.length},}\\s*$`)
      let code = lines[i++]
      while (i < lines.length) {
        const l = lines[i++]
        code += l
        if (close.test(l)) break
      }
      push(true, code)
    }
    pushProse(prose)
    return out

    function pushProse (text) {
      let at = 0
      let from = 0
      while (at < text.length) {
        if (text[at] !== '`') { at++; continue }
        let n = 1
        while (text[at + n] === '`') n++
        const run = '`'.repeat(n)
        let end = at + n
        let found = -1
        while ((end = text.indexOf(run, end)) >= 0) {
          if (text[end + n] === '`') { end += n; while (text[end] === '`') end++; continue }
          if (end > 0 && text[end - 1] === '`') { end++; continue }
          found = end
          break
        }
        // A span doesn't cross a blank line.
        if (found < 0 || /\n[ \t]*\n/.test(text.slice(at, found))) { at += n; continue }
        push(false, text.slice(from, at))
        push(true, text.slice(at, found + n))
        at = from = found + n
      }
      push(false, text.slice(from))
    }
  }

  // How much of the end of `text` is the start of a tag (0 when none).
  function heldLength (text) {
    const start = Math.max(0, text.length - MAX_HOLD)
    for (let at = text.indexOf('<', start); at >= 0; at = text.indexOf('<', at + 1)) {
      if (at > 0 && text[at + 1] !== '/' && /[A-Za-z0-9]/.test(text[at - 1])) continue
      if (PARTIAL.test(text.slice(at))) return text.length - at
    }
    return 0
  }

  const PUNCT = /[.,;:!?)\]}]/

  function removeTags (text, directives) {
    let changed = false
    const out = text.replace(TAG, (whole, name, attrs, selfClose, closeName) => {
      changed = true
      if (name && directives) directives.push({ name, attrs: parseAttrs(attrs || '') })
      return '\u0000'
    })
    if (!changed) return text
    // Tidy the gap each tag leaves: one space between words, none before
    // punctuation or at a line's ends.
    return out
      .replace(/[ \t]*\u0000(?:[ \t]*\u0000)*[ \t]*/g, (gap, offset, s) => {
        const before = s[offset - 1]
        const after = s[offset + gap.length]
        if (before === undefined || before === '\n' || after === undefined || after === '\n') return ''
        if (PUNCT.test(after)) return ''
        return /[ \t]/.test(gap) ? ' ' : ''
      })
      .replace(/\n{3,}/g, '\n\n')
  }

  function extract (input, { streaming = false } = {}) {
    const text = String(input == null ? '' : input)
    const directives = []
    if (!text.includes('<')) return { text, directives }
    const parts = segments(text)
    const last = parts[parts.length - 1]
    if (streaming && last && !last.code) {
      // What it held back leaves no blank gap at the end of the bubble.
      const held = heldLength(last.text)
      if (held) last.text = last.text.slice(0, last.text.length - held).replace(/\s+$/, '')
    }
    let out = ''
    let touched = false
    for (const part of parts) {
      if (part.code) { out += part.text; continue }
      const clean = removeTags(part.text, directives)
      if (clean !== part.text) touched = true
      out += clean
    }
    if (touched) out = out.replace(/^\s+/, '').replace(/[ \t\n]+$/, (s) => (streaming ? s.replace(/[ \t]+$/, '') : ''))
    return { text: out, directives }
  }

  const strip = (input, options) => extract(input, options).text
  const hasDirective = (input) => strip(input) !== String(input == null ? '' : input)

  return { strip, extract, hasDirective, MAX_HOLD }
})
