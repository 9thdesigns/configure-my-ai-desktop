// Markdown for the island's and quick chat's bubbles, by the web chat's rules
// (MarkdownHelper#render_markdown: escape_html, safe links only): bold,
// italics, strikethrough, inline code, links, bullet and numbered lists,
// headings, quotes, rules, fenced code blocks (with a language label and
// Copy) and tables (in a horizontal scroll wrapper, with Copy table).
//
// Safe by construction: the text is parsed into a small tree and drawn with
// createElement / createTextNode only. No HTML string is ever built, so
// nothing in a reply can become markup. A link's href is kept only when it
// is http(s): or mailto: (safeHref); anything else stays text.
//
// Streaming: a reply still being written may end inside a code fence. The
// open fence is drawn as a code block anyway (closed at the end of the
// text), so the raw ``` never flashes up. A table whose rule row hasn't come
// yet stays a paragraph until it does.
//
// Pure apart from render(), which takes the page's document. Loaded both by
// the widget and island pages (window.ChatMarkdown) and by node
// (test/chat-markdown.test.js).

(function (root, factory) {
  const api = factory()
  if (typeof module === 'object' && module.exports) module.exports = api
  else root.ChatMarkdown = api
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict'

  const FENCE = /^ {0,3}(`{3,}|~{3,})\s*([\w+#.-]*)[^\n]*$/
  const HEADING = /^ {0,3}(#{1,6})\s+(.*?)\s*#*\s*$/
  const RULE = /^ {0,3}([-*_])(\s*\1){2,}\s*$/
  const BULLET = /^(\s*)[-*+]\s+(.*)$/
  const ORDERED = /^(\s*)(\d{1,9})[.)]\s+(.*)$/
  const QUOTE = /^ {0,3}>\s?(.*)$/
  const TABLE_RULE = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/
  const TASK = /^\[([ xX])\]\s+(.*)$/

  // http(s): and mailto: only, else null.
  function safeHref (value) {
    const url = String(value || '').trim()
    if (!url || /[\s<>"]/.test(url)) return null
    if (/^https?:\/\/[^/\s]/i.test(url)) return url
    if (/^mailto:[^\s@]+@[^\s@]+$/i.test(url)) return url
    return null
  }

  const isRow = (line) => line.includes('|') && line.trim() !== '|'

  function splitRow (line) {
    let s = line.trim()
    if (s.startsWith('|')) s = s.slice(1)
    if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1)
    const cells = []
    let cur = ''
    for (let i = 0; i < s.length; i++) {
      if (s[i] === '\\' && s[i + 1] === '|') { cur += '|'; i++; continue }
      if (s[i] === '|') { cells.push(cur.trim()); cur = ''; continue }
      cur += s[i]
    }
    cells.push(cur.trim())
    return cells
  }

  function alignOf (cell) {
    const c = cell.trim()
    if (c.startsWith(':') && c.endsWith(':')) return 'center'
    if (c.endsWith(':')) return 'right'
    return null
  }

  // The text as blocks:
  //   { type: 'p', text } | { type: 'h', level, text } | { type: 'hr' }
  //   { type: 'code', lang, text, open } | { type: 'quote', blocks }
  //   { type: 'ul' | 'ol', start, items: [{ text, checked }] }
  //   { type: 'table', head: [text], align: [..], rows: [[text]] }
  // `open` is a fence the text ended inside (streaming).
  function parse (input) {
    const lines = String(input || '').replace(/\r\n?/g, '\n').split('\n')
    const blocks = []
    let para = []
    const flush = () => {
      if (para.length) blocks.push({ type: 'p', text: para.join('\n') })
      para = []
    }
    let i = 0
    while (i < lines.length) {
      const line = lines[i]
      let m
      if ((m = FENCE.exec(line))) {
        flush()
        const marker = m[1]
        const body = []
        i++
        let closed = false
        while (i < lines.length) {
          const l = lines[i]
          if (l.trim().startsWith(marker[0].repeat(marker.length)) && /^\s*[`~]+\s*$/.test(l)) { closed = true; i++; break }
          body.push(l)
          i++
        }
        blocks.push({ type: 'code', lang: m[2] || '', text: body.join('\n'), open: !closed })
        continue
      }
      if (!line.trim()) { flush(); i++; continue }
      if ((m = HEADING.exec(line))) { flush(); blocks.push({ type: 'h', level: m[1].length, text: m[2] }); i++; continue }
      if (RULE.test(line) && !para.length) { blocks.push({ type: 'hr' }); i++; continue }
      if (isRow(line) && i + 1 < lines.length && TABLE_RULE.test(lines[i + 1]) && lines[i + 1].includes('-')) {
        flush()
        const head = splitRow(line)
        const align = splitRow(lines[i + 1]).map(alignOf)
        const rows = []
        i += 2
        while (i < lines.length && lines[i].trim() && isRow(lines[i])) {
          const cells = splitRow(lines[i])
          rows.push(head.map((_, c) => cells[c] || ''))
          i++
        }
        blocks.push({ type: 'table', head, align: head.map((_, c) => align[c] || null), rows })
        continue
      }
      if (QUOTE.test(line)) {
        flush()
        const body = []
        while (i < lines.length && (m = QUOTE.exec(lines[i]))) { body.push(m[1]); i++ }
        blocks.push({ type: 'quote', blocks: parse(body.join('\n')) })
        continue
      }
      const bullet = BULLET.exec(line)
      const ordered = bullet ? null : ORDERED.exec(line)
      if (bullet || ordered) {
        flush()
        const type = bullet ? 'ul' : 'ol'
        const re = bullet ? BULLET : ORDERED
        const items = []
        while (i < lines.length) {
          const l = lines[i]
          const im = re.exec(l)
          if (im) {
            const text = bullet ? im[2] : im[3]
            const task = TASK.exec(text)
            items.push(task ? { text: task[2], checked: task[1] !== ' ' } : { text, checked: null })
            i++
            continue
          }
          // A continuation line (indented, or a nested item of the other
          // kind) joins the item above.
          if (l.trim() && /^\s{2,}/.test(l) && items.length) { items[items.length - 1].text += `\n${l.trim()}`; i++; continue }
          break
        }
        blocks.push({ type, start: ordered ? Number(ordered[2]) : 1, items })
        continue
      }
      para.push(line)
      i++
    }
    flush()
    return blocks
  }

  // Inline spans: [{ t: 'text', v } | { t: 'code', v } | { t: 'br' } |
  // { t: 'strong' | 'em' | 'del', c: [...] } | { t: 'link', href, c: [...] }]
  const URL_RE = /^(https?:\/\/[^\s<>()]*[^\s<>().,;:!?'"\]])/i
  function inline (text) {
    const out = []
    let buf = ''
    const push = (node) => {
      if (buf) { out.push({ t: 'text', v: buf }); buf = '' }
      out.push(node)
    }
    const s = String(text || '')
    let i = 0
    while (i < s.length) {
      const ch = s[i]
      const rest = s.slice(i)
      if (ch === '\\' && /[\\`*_~[\]()#|>-]/.test(s[i + 1] || '')) { buf += s[i + 1]; i += 2; continue }
      if (ch === '\n') { push({ t: 'br' }); i++; continue }
      if (ch === '`') {
        const run = /^`+/.exec(rest)[0]
        const end = s.indexOf(run, i + run.length)
        if (end > i) { push({ t: 'code', v: s.slice(i + run.length, end).trim() || s.slice(i + run.length, end) }); i = end + run.length; continue }
        buf += run
        i += run.length
        continue
      }
      let m
      if ((m = /^(\*\*|__)(?=\S)([\s\S]*?\S)\1/.exec(rest))) { push({ t: 'strong', c: inline(m[2]) }); i += m[0].length; continue }
      if ((m = /^~~(?=\S)([\s\S]*?\S)~~/.exec(rest))) { push({ t: 'del', c: inline(m[1]) }); i += m[0].length; continue }
      if ((m = /^\*(?=[^\s*])([\s\S]*?[^\s*])\*(?!\*)/.exec(rest)) || ((!i || /\W/.test(s[i - 1])) && (m = /^_(?=[^\s_])([\s\S]*?[^\s_])_(?!\w)/.exec(rest)))) {
        push({ t: 'em', c: inline(m[1]) })
        i += m[0].length
        continue
      }
      if (ch === '[' && (m = /^\[([^\]\n]+)\]\(\s*<?((?:[^()\s<>]|\([^()\s]*\))+)>?(?:\s+"[^"]*")?\s*\)/.exec(rest))) {
        const href = safeHref(m[2])
        if (href) push({ t: 'link', href, c: inline(m[1]) })
        else buf += m[1]
        i += m[0].length
        continue
      }
      if (ch === '<' && (m = /^<((?:https?:\/\/|mailto:)[^\s>]+)>/i.exec(rest))) {
        const href = safeHref(m[1])
        if (href) { push({ t: 'link', href, c: [{ t: 'text', v: m[1].replace(/^mailto:/i, '') }] }); i += m[0].length; continue }
      }
      if ((ch === 'h' || ch === 'H') && (!i || /[\s(]/.test(s[i - 1])) && (m = URL_RE.exec(rest))) {
        push({ t: 'link', href: m[1], c: [{ t: 'text', v: m[1] }] })
        i += m[1].length
        continue
      }
      buf += ch
      i++
    }
    if (buf) out.push({ t: 'text', v: buf })
    return out
  }

  // The plain text of inline spans (a table's Copy, aria labels).
  function spansText (spans) {
    return spans.map((n) => (n.t === 'text' || n.t === 'code' ? n.v : n.t === 'br' ? '\n' : spansText(n.c || []))).join('')
  }

  // A table as tab-separated text, the header first.
  function tableText (block) {
    const row = (cells) => cells.map((c) => spansText(inline(c)).replace(/\s+/g, ' ')).join('\t')
    return [row(block.head), ...block.rows.map(row)].join('\n')
  }

  // Does the text use any markdown at all? (A plain reply keeps its single
  // text node, so a streaming one patches in place.)
  const MARKS = /[*_`~[\]|#>]|^\s*([-+]|\d+[.)])\s|https?:\/\/|mailto:/m
  const hasMarkdown = (text) => MARKS.test(String(text || ''))

  // --- Drawing -----------------------------------------------------------------

  // The text as a DocumentFragment of safe nodes, in `doc`.
  //   onCopy(text)   — Copy on a code block or table (main's clipboard)
  //   onLink(href)   — a link was clicked (main opens it; the page never navigates)
  function render (text, doc, { onCopy = null, onLink = null } = {}) {
    const frag = doc.createDocumentFragment()
    const el = (tag, className) => {
      const node = doc.createElement(tag)
      if (className) node.className = className
      return node
    }
    const copyButton = (label, value) => {
      const b = el('button', 'md-copy')
      b.type = 'button'
      b.textContent = label
      b.setAttribute('aria-label', label)
      b.addEventListener('click', (event) => {
        event.preventDefault()
        event.stopPropagation()
        if (onCopy) onCopy(value)
        b.textContent = 'Copied'
        setTimeout(() => { b.textContent = label }, 1200)
      })
      return b
    }
    const spans = (parent, nodes) => {
      for (const n of nodes) {
        if (n.t === 'text') parent.append(doc.createTextNode(n.v))
        else if (n.t === 'br') parent.append(el('br'))
        else if (n.t === 'code') { const c = el('code', 'md-code'); c.textContent = n.v; parent.append(c) }
        else if (n.t === 'link') {
          // A cited source ([n](url), citeLinks) is a small chip, as on the web (#2303).
          const cite = n.c.length === 1 && n.c[0].t === 'text' && /^\d{1,3}$/.test(n.c[0].v)
          const a = el('a', cite ? 'md-link md-cite' : 'md-link')
          if (cite) a.setAttribute('aria-label', 'Source ' + n.c[0].v)
          a.setAttribute('href', n.href)
          a.setAttribute('title', n.href)
          a.setAttribute('rel', 'noopener noreferrer')
          a.addEventListener('click', (event) => {
            event.preventDefault()
            event.stopPropagation()
            if (onLink) onLink(n.href)
          })
          spans(a, n.c)
          parent.append(a)
        } else {
          const tag = n.t === 'strong' ? 'strong' : n.t === 'em' ? 'em' : 'del'
          const node = el(tag)
          spans(node, n.c)
          parent.append(node)
        }
      }
      return parent
    }
    const blocks = (parent, list) => {
      for (const b of list) {
        if (b.type === 'p') parent.append(spans(el('p', 'md-p'), inline(b.text)))
        else if (b.type === 'h') parent.append(spans(el('p', `md-h md-h${Math.min(b.level, 3)}`), inline(b.text)))
        else if (b.type === 'hr') parent.append(el('hr', 'md-hr'))
        else if (b.type === 'quote') parent.append(blocks(el('blockquote', 'md-quote'), b.blocks))
        else if (b.type === 'ul' || b.type === 'ol') {
          const list = el(b.type, 'md-list')
          if (b.type === 'ol' && b.start !== 1) list.setAttribute('start', String(b.start))
          for (const item of b.items) {
            const li = el('li')
            if (item.checked !== null) {
              li.className = 'md-task'
              const box = el('span', `md-check${item.checked ? ' is-checked' : ''}`)
              box.setAttribute('role', 'img')
              box.setAttribute('aria-label', item.checked ? 'Done' : 'Not done')
              li.append(box)
            }
            spans(li, inline(item.text))
            list.append(li)
          }
          parent.append(list)
        } else if (b.type === 'code') {
          const wrap = el('div', 'md-codeblock')
          const head = el('div', 'md-codehead')
          const label = el('span', 'md-lang')
          label.textContent = b.lang || 'code'
          head.append(label, copyButton('Copy', b.text))
          const pre = el('pre', 'md-pre')
          const code = el('code')
          code.textContent = b.text
          pre.append(code)
          wrap.append(head, pre)
          if (b.open) wrap.setAttribute('data-open', '')
          parent.append(wrap)
        } else if (b.type === 'table') {
          const wrap = el('div', 'md-table')
          const scroll = el('div', 'md-table-scroll')
          scroll.tabIndex = 0
          const table = el('table')
          const thead = el('thead')
          const hr = el('tr')
          b.head.forEach((cell, c) => {
            const th = el('th')
            if (b.align[c]) th.style.textAlign = b.align[c]
            hr.append(spans(th, inline(cell)))
          })
          thead.append(hr)
          const tbody = el('tbody')
          for (const row of b.rows) {
            const tr = el('tr')
            row.forEach((cell, c) => {
              const td = el('td')
              if (b.align[c]) td.style.textAlign = b.align[c]
              tr.append(spans(td, inline(cell)))
            })
            tbody.append(tr)
          }
          table.append(thead, tbody)
          scroll.append(table)
          const foot = el('div', 'md-table-foot')
          foot.append(copyButton('Copy table', tableText(b)))
          wrap.append(scroll, foot)
          parent.append(wrap)
        }
      }
      return parent
    }
    blocks(frag, parse(text))
    return frag
  }

  // --- Citations and result cards (configure-my-ai #2302 / #2303, CMAD-133) ---

  const CITE = /\[\^?(\d{1,3})\](?![(\[:])/g

  // [n] (or [^n] with no footnote of its own) for a source that exists →
  // [n](url), outside code, so it draws as a citation chip (.md-cite).
  // Links ([text][1], [1](url), [1]: url) and numbers past the list stay.
  function citeLinks (text, sources) {
    const list = Array.isArray(sources) ? sources.filter((s) => s && safeHref(String(s.url || ''))) : []
    if (!text || !list.length || !String(text).includes('[')) return text
    const footnotes = new Set(Array.from(String(text).matchAll(/^\[\^(\d{1,3})\]:/gm), (m) => m[1]))
    return String(text).split(/(\x60\x60\x60[\s\S]*?\x60\x60\x60|\x60[^\x60\n]*\x60)/).map((part, i) => {
      if (i % 2 === 1) return part
      return part.replace(CITE, (whole, num, offset) => {
        const before = offset > 0 ? part[offset - 1] : ''
        if (before === ']' || before === '!' || before === '\\') return whole
        const n = Number(num)
        if (n < 1 || n > list.length) return whole
        if (whole.startsWith('[^') && footnotes.has(num)) return whole
        return '[' + n + '](' + list[n - 1].url + ')'
      })
    }).join('')
  }

  const domainOf = (url) => { const m = /^https?:\/\/(?:www\.)?([^/?#]+)/i.exec(String(url)); return m ? m[1] : String(url) }
  const RESULT_ICON = { product: '🛍️', flight: '✈️', place: '📍', order: '📦' }

  // Under a reply: its result cards (tappable rows, price on the right) and
  // the numbered sources it cited. Only http(s) links; text only, never markup.
  //   reply: { sources?: [{ title, url }], results?: { kind, title, items: [{ title, url, price, subtitle, meta }] } }
  function replyCards (reply, doc, { onLink = null } = {}) {
    if (!reply) return null
    const el = (tag, className, text) => {
      const node = doc.createElement(tag)
      if (className) node.className = className
      if (text != null) node.textContent = text
      return node
    }
    const link = (className, href, label) => {
      const a = el('a', className)
      a.setAttribute('href', href)
      a.setAttribute('rel', 'noopener noreferrer')
      if (label) a.setAttribute('aria-label', label)
      a.addEventListener('click', (event) => { event.preventDefault(); event.stopPropagation(); if (onLink) onLink(href) })
      return a
    }
    const wrap = el('div', 'reply-cards')
    const results = reply.results && Array.isArray(reply.results.items) ? reply.results : null
    if (results) {
      const box = el('div', 'reply-results')
      if (results.title) box.append(el('div', 'reply-results-title', results.title))
      for (const item of results.items.slice(0, 6)) {
        const href = safeHref(String(item.url || ''))
        if (!href || !item.title) continue
        const row = link('reply-result', href, [item.title, item.price].filter(Boolean).join(', '))
        row.append(el('span', 'reply-result-icon', RESULT_ICON[results.kind] || '🔗'))
        const body = el('span', 'reply-result-body')
        body.append(el('span', 'reply-result-title', item.title))
        const sub = [item.subtitle, item.meta].filter(Boolean).join(' · ')
        if (sub) body.append(el('span', 'reply-result-sub', sub))
        row.append(body)
        if (item.price) row.append(el('span', 'reply-result-price', item.price))
        box.append(row)
      }
      if (box.querySelector('.reply-result')) wrap.append(box)
    }
    const sources = Array.isArray(reply.sources) ? reply.sources.filter((s) => s && safeHref(String(s.url || ''))) : []
    if (sources.length) {
      const row = el('div', 'reply-sources')
      sources.forEach((s, i) => {
        const pill = link('reply-source', safeHref(String(s.url)), 'Source ' + (i + 1) + ': ' + (s.title || s.url))
        pill.append(el('span', 'reply-source-n', String(i + 1)), el('span', 'reply-source-host', domainOf(s.url)))
        pill.setAttribute('title', s.title || s.url)
        row.append(pill)
      })
      wrap.append(row)
    }
    return wrap.childNodes.length ? wrap : null
  }

  return { parse, inline, safeHref, spansText, tableText, hasMarkdown, render, citeLinks, replyCards }
})
