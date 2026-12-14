// A Manager reply coming in on the island, the same way the web chat shows it
// (Parity P12; the web's lib/streaming_reveal and Autopilot::LiveBeat):
//
//   * whole words, oldest first, never slower than MIN_CPS characters a
//     second and never more than CATCH_UP_MS behind what has arrived — so a
//     beat that lands whole from the stream comes in quickly instead of
//     popping, and a long reply never drags;
//   * never half-rendered markdown: the shown text stops before an open
//     **, __, ~~, `inline code`, a link still being written, or a table
//     row whose line has not ended. A code fence still open paints as a code
//     block being written (chat-markdown.js), never as raw backticks, the
//     way the web's LiveBeat does. What is shown is always a prefix of the
//     finished reply, so nothing repaints as something else.
//
// Pure (no DOM): loaded by island.html (window.ReplyReveal) and by node
// (test/reply-reveal.test.js).

(function (root, factory) {
  const api = factory()
  if (typeof module === 'object' && module.exports) module.exports = api
  else root.ReplyReveal = api
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict'

  const MIN_CPS = 40
  const CATCH_UP_MS = 600
  // A reply settling finishes what is left quickly (the web's
  // SETTLE_CATCH_UP_MS).
  const SETTLE_CATCH_UP_MS = 250
  // The lines box follows the newest words while the reader is this close
  // to its bottom.
  const FOLLOW_SLACK = 80

  // Characters a second for `backlog` characters with `leftMs` to go.
  function revealRate (backlog, leftMs = CATCH_UP_MS) {
    const b = Math.max(0, Number(backlog) || 0)
    const left = Math.max(16, Number(leftMs) || 0)
    return Math.max(MIN_CPS, b / (left / 1000))
  }

  // Up to the last whitespace at or before n: a word is never half shown.
  function wordCut (text, n) {
    if (n >= text.length) return text.length
    if (/\s/.test(text[n])) return n
    const at = text.lastIndexOf(' ', n)
    const nl = text.lastIndexOf('\n', n)
    return Math.max(0, at, nl)
  }

  const FENCE = /^\s*(```|~~~)/
  const PAIRS = ['**', '__', '~~']

  function offsets (text, re) {
    const out = []
    const g = new RegExp(re.source, 'g')
    let m
    while ((m = g.exec(text))) { out.push(m.index); if (m[0] === '') g.lastIndex++ }
    return out
  }

  // Where the earliest still-open inline marker of `para` starts, or -1.
  function openInlineAt (text) {
    // Closed code blocks are code, not markdown: masked out, same length.
    const para = String(text).replace(/^[ \t]*(```|~~~)[^\n]*\n[\s\S]*?^[ \t]*\1[^\n]*$/gm, (c) => c.replace(/[^\n]/g, ' '))
    const cuts = []
    const ticks = offsets(para, /(?<!`)`(?!`)/)
    if (ticks.length % 2) cuts.push(ticks[ticks.length - 1])
    const prose = para.replace(/`[^`\n]*`/g, (c) => ' '.repeat(c.length))
    for (const mark of PAIRS) {
      const at = offsets(prose, new RegExp(mark.replace(/[*~]/g, '\\$&')))
      if (at.length % 2) cuts.push(at[at.length - 1])
    }
    const start = prose.lastIndexOf('[')
    if (start >= 0) {
      const tail = prose.slice(start)
      const close = tail.indexOf(']')
      if (close < 0 || (tail[close + 1] === '(' && tail.indexOf(')', close + 2) < 0)) cuts.push(start)
    }
    return cuts.length ? Math.min(...cuts) : -1
  }

  // The longest safe prefix of `text` no longer than n characters.
  function safePrefix (text, n) {
    const full = String(text == null ? '' : text)
    let t = full.slice(0, wordCut(full, Math.max(0, Math.floor(n))))
    if (t.length === full.length) return full
    // Inside a code fence still open: the code block paints as it is
    // written; nothing in it is markdown to hold back.
    const fences = t.split('\n').filter((l) => FENCE.test(l)).length
    if (fences % 2) return t.replace(/\s+$/, '')
    // A table row whose line has not ended yet.
    const last = t.slice(t.lastIndexOf('\n') + 1)
    if (t.includes('\n') && /^\s*\|/.test(last)) t = t.slice(0, t.lastIndexOf('\n'))
    // Inline markdown still open in the last paragraph.
    const brk = t.search(/\n[ \t]*\n(?![\s\S]*\n[ \t]*\n)/)
    const from = brk >= 0 ? t.indexOf('\n', brk + 1) + 1 : 0
    const cut = openInlineAt(t.slice(from))
    if (cut >= 0) t = t.slice(0, from + cut)
    return t.replace(/\s+$/, '')
  }

  // One frame: { shown, carry, left } → the next, given the full text so far.
  function step (state, text, dtMs) {
    const total = String(text || '').length
    let { shown = 0, carry = 0, left = CATCH_UP_MS } = state || {}
    if (shown >= total) return { shown: total, carry: 0, left: 0 }
    carry += revealRate(total - shown, left) * Math.max(0, dtMs) / 1000
    left = Math.max(0, left - dtMs)
    const whole = Math.floor(carry)
    carry -= whole
    shown = Math.min(total, shown + whole)
    if (left === 0) shown = total
    return { shown, carry, left }
  }

  return { MIN_CPS, CATCH_UP_MS, SETTLE_CATCH_UP_MS, FOLLOW_SLACK, revealRate, safePrefix, step, openInlineAt }
})
