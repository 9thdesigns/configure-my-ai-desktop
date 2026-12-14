// The composer's "/" menu (Grok parity P1), for the island's Manager
// composer: the web's rules (configure-my-ai app/javascript/lib/
// bot_mentions.js), so the same keystrokes send the same words.
//
//   slashAt(text, caret)            — { start, query } when the caret ends a
//                                      "/word" at the start or after a space
//   filterMenu(menu, query)         — [{ section, item }]: Skills, Bots and
//                                      Actions, each fuzzily filtered
//   removeSlashWord(text, start, caret)
//   chipLabel(entry)                — "/write-a-page", "/pdf-tools"
//   chipSentence(entry, text)       — "Write a page: <text>",
//                                      "Use the PDF tools skill: <text>"
//   sanitizeMenu(json)              — GET /composer/menu's answer, kept to
//                                      plain strings (main does this too)
//   createSlashMenu({ input, host, load, onChip, onLayout, doc }) — the menu
//                                      under a textarea (island-view.js)
//
// What a pick sends is a plain sentence, because the model reads the words:
// there is no hidden command channel behind the slash. A bot pick writes
// "@slug " into the text, like the @ menu.
//
// Loaded by island.html (window.SlashMenu) and by node
// (test/slash-menu.test.js).

(function (root, factory) {
  const api = factory()
  if (typeof module === 'object' && module.exports) module.exports = api
  else root.SlashMenu = api
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict'

  const SLASH_CARET = /(^|\s)\/([\w-]{0,63})$/
  const MENU_LIMITS = Object.freeze({ skills: 8, bots: 6, actions: 4 })
  const SECTION_TITLES = Object.freeze({ skills: 'Skills', bots: 'Bots', actions: 'Actions' })
  const ROW_PX = 36
  const MAX_ROWS = 8
  const ROOM_ABOVE_PX = 200
  const OPEN_MS = 120
  const CLOSE_MS = 90

  function slashAt (text, caret) {
    const before = String(text == null ? '' : text).slice(0, caret)
    const m = before.match(SLASH_CARET)
    if (!m) return null
    return { start: before.length - m[2].length - 1, query: m[2].toLowerCase() }
  }

  // Lower is better; null when it does not match. A prefix beats a word
  // start beats a substring beats a scattered subsequence.
  function fuzzyScore (text, query) {
    const t = String(text == null ? '' : text).toLowerCase()
    const q = String(query == null ? '' : query).toLowerCase()
    if (!q) return 0
    if (t.startsWith(q)) return 0
    if (t.split(/[\s_-]+/).some((w) => w.startsWith(q))) return 1
    const at = t.indexOf(q)
    if (at >= 0) return 2 + at / 100
    let pos = -1
    let gaps = 0
    for (const ch of q) {
      const next = t.indexOf(ch, pos + 1)
      if (next < 0) return null
      if (pos >= 0) gaps += next - pos - 1
      pos = next
    }
    return 10 + gaps
  }

  function rank (items, query, fields, limit) {
    const list = Array.isArray(items) ? items : []
    if (!query) return list.slice(0, limit)
    return list
      .map((item, i) => {
        const scores = fields.map((f) => fuzzyScore(item[f], query)).filter((s) => s !== null)
        return scores.length ? { item, i, score: Math.min(...scores) } : null
      })
      .filter(Boolean)
      .sort((a, b) => a.score - b.score || a.i - b.i)
      .slice(0, limit)
      .map((e) => e.item)
  }

  function filterMenu (menu, query, { bots = true } = {}) {
    const sections = [
      ['skills', ((menu && menu.skills) || []).map((s) => ({ ...s, key: s.key || s.id })), ['key', 'name']],
      ['bots', bots ? ((menu && menu.bots) || []) : [], ['slug', 'name']],
      ['actions', ((menu && menu.actions) || []).map((a) => ({ ...a, name: a.label })), ['key', 'name']],
    ]
    return sections.flatMap(([section, items, fields]) => rank(items, query, fields, MENU_LIMITS[section]).map((item) => ({ section, item })))
  }

  function removeSlashWord (text, start, caret) {
    const value = String(text == null ? '' : text)
    const after = value.slice(caret).replace(/^[\w-]*/, '')
    const before = value.slice(0, start)
    return { text: before + (before.endsWith(' ') ? after.replace(/^ /, '') : after), caret: start }
  }

  function chipLabel (entry) {
    const item = (entry && entry.item) || {}
    const raw = String((entry && entry.section === 'actions' ? item.label : item.key) || item.name || '')
    return '/' + raw.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
  }

  function chipSentence (entry, text) {
    const item = (entry && entry.item) || {}
    const lead = entry && entry.section === 'skills'
      ? `Use the ${item.name || item.key} skill`
      : String(item.prompt || item.label || item.name || '')
    const rest = String(text == null ? '' : text).trim()
    if (!lead) return rest
    return rest ? `${lead}: ${rest}` : lead
  }

  // The server's lists as plain strings only (the faces are HTML and are
  // never drawn here).
  const str = (v, max = 200) => (typeof v === 'string' || typeof v === 'number' ? String(v).replace(/\s+/g, ' ').trim().slice(0, max) : '')
  function sanitizeMenu (json) {
    const list = (v, n = 50) => (Array.isArray(v) ? v.slice(0, n).filter((x) => x && typeof x === 'object') : [])
    if (!json || typeof json !== 'object') return null
    return {
      skills: list(json.skills).map((s) => ({ id: str(s.id), key: str(s.key || s.id, 80), name: str(s.name), summary: str(s.summary, 120) })).filter((s) => s.key && s.name),
      bots: list(json.bots).map((b) => ({ id: str(b.id), slug: str(b.slug, 80), name: str(b.name), paused: b.paused === true })).filter((b) => /^[\w-]+$/.test(b.slug) && b.name),
      actions: list(json.actions, 12).map((a) => ({ key: str(a.key, 40), label: str(a.label, 60), prompt: str(a.prompt) })).filter((a) => a.key && a.label),
    }
  }

  // --- The menu under a textarea ----------------------------------------------
  //
  //   input   — the textarea
  //   host    — the positioned element the menu is placed in
  //   anchor  — the element the menu sits above (or below) — the pill
  //   load()  — Promise<menu | null> (cached by the caller)
  //   onChip(entry | null) — a skill or action was picked (null: removed)
  //   onLayout() — the menu opened, moved or closed (hit areas, height)
  //   maxBottom — the lowest y (in the page) a menu may reach
  function createSlashMenu ({ input, host, anchor, load, onChip = () => {}, onLayout = () => {}, maxBottom = Infinity, doc = document, reducedMotion = () => false } = {}) {
    const menu = doc.createElement('div')
    menu.className = 'menu slash-menu'
    menu.id = 'island-slash-menu'
    menu.setAttribute('role', 'listbox')
    menu.setAttribute('aria-label', 'Skills, bots and actions')
    menu.dataset.noDrag = ''
    menu.hidden = true
    host.append(menu)
    input.setAttribute('aria-controls', menu.id)
    input.setAttribute('aria-autocomplete', 'list')

    let data = null
    let rows = []
    let active = 0
    let at = null // { start, query }
    let composing = false
    let closeTimer = 0
    let seq = 0

    const isOpen = () => !menu.hidden && !menu.classList.contains('is-closing')

    function place () {
      const hr = host.getBoundingClientRect()
      const ar = anchor.getBoundingClientRect()
      const above = ar.top - 8
      const below = Math.min(maxBottom, (doc.defaultView && doc.defaultView.innerHeight) || Infinity) - ar.bottom - 8
      const down = above < ROOM_ABOVE_PX && below > above
      const room = Math.max(ROW_PX * 2, Math.floor(down ? below : above))
      menu.style.maxHeight = `${Math.min(room, ROW_PX * MAX_ROWS + 40)}px`
      menu.style.left = `${Math.round(ar.left - hr.left)}px`
      if (down) {
        menu.style.bottom = ''
        menu.style.top = `${Math.round(ar.bottom - hr.top + 6)}px`
      } else {
        menu.style.top = ''
        menu.style.bottom = `${Math.round(hr.bottom - ar.top + 6)}px`
      }
      menu.dataset.direction = down ? 'down' : 'up'
    }

    function draw () {
      rows = filterMenu(data, at ? at.query : '')
      menu.textContent = ''
      if (!rows.length) {
        const empty = doc.createElement('div')
        empty.className = 'slash-empty'
        empty.textContent = data ? 'Nothing matches' : 'Loading…'
        menu.append(empty)
      }
      let last = null
      rows.forEach((entry, i) => {
        if (entry.section !== last) {
          last = entry.section
          const head = doc.createElement('div')
          head.className = 'slash-section'
          head.setAttribute('role', 'presentation')
          head.textContent = SECTION_TITLES[entry.section]
          menu.append(head)
        }
        const row = doc.createElement('div')
        row.className = 'menu-item slash-item'
        row.id = `slash-opt-${i}`
        row.setAttribute('role', 'option')
        row.dataset.index = String(i)
        const item = entry.item
        const icon = doc.createElement('span')
        icon.className = 'slash-icon'
        icon.setAttribute('aria-hidden', 'true')
        icon.textContent = entry.section === 'bots' ? (item.name || '?').slice(0, 1).toUpperCase() : entry.section === 'skills' ? '/' : '+'
        const label = doc.createElement('span')
        label.className = 'menu-label'
        label.textContent = entry.section === 'bots' ? item.name : entry.section === 'skills' ? item.name : item.label
        row.append(icon, label)
        const hint = entry.section === 'bots' ? `@${item.slug}` : entry.section === 'skills' ? item.summary : ''
        if (hint) {
          const h = doc.createElement('span')
          h.className = 'slash-hint'
          h.textContent = hint
          row.append(h)
        }
        row.addEventListener('pointerdown', (event) => { event.preventDefault() })
        row.addEventListener('click', (event) => { event.preventDefault(); pick(i) })
        menu.append(row)
      })
      active = Math.min(active, Math.max(0, rows.length - 1))
      mark()
    }

    function mark () {
      menu.querySelectorAll('.slash-item').forEach((row) => {
        const on = Number(row.dataset.index) === active
        row.classList.toggle('is-active', on)
        row.setAttribute('aria-selected', String(on))
        if (on && typeof row.scrollIntoView === 'function') row.scrollIntoView({ block: 'nearest' })
      })
      if (rows.length && isOpen()) input.setAttribute('aria-activedescendant', `slash-opt-${active}`)
      else input.removeAttribute('aria-activedescendant')
    }

    function open () {
      clearTimeout(closeTimer)
      const was = isOpen()
      menu.hidden = false
      menu.classList.remove('is-closing')
      input.setAttribute('aria-expanded', 'true')
      draw()
      place()
      if (!was) {
        menu.classList.remove('is-open')
        if (reducedMotion()) menu.classList.add('is-open')
        else requestAnimationFrame(() => menu.classList.add('is-open'))
      }
      onLayout()
      if (!data) {
        const mine = ++seq
        Promise.resolve().then(load).catch(() => null).then((m) => {
          if (mine !== seq || !m) return
          data = m
          if (isOpen()) { draw(); place(); onLayout() }
        })
      }
    }

    function close () {
      at = null
      if (menu.hidden || menu.classList.contains('is-closing')) return
      input.setAttribute('aria-expanded', 'false')
      input.removeAttribute('aria-activedescendant')
      menu.classList.remove('is-open')
      menu.classList.add('is-closing')
      clearTimeout(closeTimer)
      closeTimer = setTimeout(() => {
        menu.hidden = true
        menu.classList.remove('is-closing')
        onLayout()
      }, reducedMotion() ? 0 : CLOSE_MS)
      onLayout()
    }

    function update () {
      if (composing) return close()
      const next = input.selectionStart === input.selectionEnd ? slashAt(input.value, input.selectionStart) : null
      if (!next) return close()
      if (!at || at.query !== next.query) active = 0
      at = next
      open()
    }

    function pick (i) {
      const entry = rows[i]
      if (!entry || !at) return
      const caret = input.selectionStart
      const cut = removeSlashWord(input.value, at.start, caret)
      if (entry.section === 'bots') {
        const mention = `@${entry.item.slug} `
        input.value = cut.text.slice(0, cut.caret) + mention + cut.text.slice(cut.caret)
        input.setSelectionRange(cut.caret + mention.length, cut.caret + mention.length)
      } else {
        input.value = cut.text
        input.setSelectionRange(cut.caret, cut.caret)
        onChip(entry)
      }
      close()
      input.dispatchEvent(new Event('input', { bubbles: true }))
      input.focus()
    }

    // Before the composer's own keys (Enter sends, Esc closes the island).
    input.addEventListener('keydown', (event) => {
      if (!isOpen() || event.isComposing) return
      const stop = () => { event.preventDefault(); event.stopImmediatePropagation(); event.stopPropagation() }
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        if (!rows.length) return
        stop()
        active = (active + (event.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length
        mark()
      } else if ((event.key === 'Enter' && !event.shiftKey) || event.key === 'Tab') {
        if (!rows.length) { if (event.key === 'Tab') return; return close() }
        stop()
        pick(active)
      } else if (event.key === 'Escape') {
        stop()
        close()
      }
    }, true)
    input.addEventListener('input', (event) => { if (!event.isComposing) update() })
    input.addEventListener('click', update)
    input.addEventListener('keyup', (event) => { if (event.key === 'ArrowLeft' || event.key === 'ArrowRight' || event.key === 'Home' || event.key === 'End') update() })
    input.addEventListener('compositionstart', () => { composing = true; close() })
    input.addEventListener('compositionend', () => { composing = false })
    input.addEventListener('blur', () => close())

    return { close, update, isOpen, element: menu, reset () { data = null; seq++ } }
  }

  return { slashAt, fuzzyScore, filterMenu, removeSlashWord, chipLabel, chipSentence, sanitizeMenu, createSlashMenu, MENU_LIMITS, ROOM_ABOVE_PX, OPEN_MS, CLOSE_MS }
})
