// The widget window's page (src/widget.html): the dock of bot avatars and the
// quick-chat popover. It renders only what main sends over window.cmaWidget
// (src/widget-preload.js) and sets every string as text, never as HTML. It has
// no network access and no credentials; every action is a request to main.

(() => {
  'use strict'

  const api = window.cmaWidget
  if (!api) return
  // Paused while locked, asleep, hidden or covered; solid under reduced
  // transparency (ambient-view.js).
  if (window.Ambient) window.Ambient.attach(document, api.onAmbient)

  // Room inside the window for the dock's shadow, above and below it
  // (widget-window.js DOCK_SHADOW_TOP/BOTTOM say the same).
  const SHADOW_TOP = 24
  const SHADOW_BOTTOM = 40

  const $ = (sel, root = document) => root.querySelector(sel)
  const dock = $('#dock')
  const botsEl = $('[data-role="bots"]', dock)
  const popover = $('#popover')
  const picker = $('#picker')
  const recentsEl = $('#recents')
  const pickerQuery = $('[data-role="picker-query"]', picker)
  const pickerList = $('[data-role="picker-list"]', picker)
  const addButton = $('[data-role="add"]', dock)
  const workspaceButton = $('[data-role="workspace"]', dock)
  const messagesEl = $('[data-role="messages"]', popover)
  const pendingEl = $('[data-role="pending"]', popover)
  // Handed-off work that stopped before it finished, with Resume
  // (chat-interrupted.js); absent from an older server.
  const interruptedEl = $('[data-role="interrupted"]', popover)
  let resumingId = null
  let interruptedKey = null
  const composer = $('[data-role="composer"]', popover)
  const compose = $('[data-role="compose"]', popover)
  const sendButton = $('.composer-send', composer)
  // The composer's animated placeholder (typing-placeholder.js): it types
  // its hints on one line while the field is empty and the popover open.
  const placeholderTyping = window.TypingPlaceholder.create($('[data-role="compose-placeholder"]', popover))
  const syncPlaceholder = () => placeholderTyping.setActive(!popover.hidden && !compose.value && !attached && !tray.files.length)
  const screenEl = $('[data-role="screen"]', popover)
  const format = window.ChatFormat

  let view = { bots: [], candidates: [], focused_bot_id: null }
  let layout = { expanded: false, dockTop: 0, popoverTop: 0, popoverHeight: 0, botId: null }
  let conversation = null
  // The pending card on screen: 'kind:id', null for none, undefined to force a
  // redraw.
  let pendingKey
  let selected = new Set()
  let busy = false
  // Share screen: what main allows (the server takes screenshots; the user's
  // switch), the screenshot held for this chat (a small preview only — the
  // image stays in main), whether a capture is under way, and the notice.
  let screenState = { available: false, enabled: false }
  let attached = null
  let capturingHere = false
  let capturingMain = false
  let notice = null
  // Files for the next message (dropped or pasted on the composer): main
  // holds them; this is its tray ({ files: [{ id, name, size, mime,
  // preview }], refusals: [{ reason }] }). `filesState` is whether this
  // chat takes files at all (widget.json lists 'file') and the limits.
  let tray = { files: [], refusals: [] }
  let filesState = { available: false, max_files: 5, max_file_bytes: 20 * 1024 * 1024 }
  const trayEl = $('[data-role="tray"]', popover)
  const md = window.ChatMarkdown
  const att = window.ChatAttachments
  const directives = window.ChatDirectives
  // A reply's action cards (chat-actions.js): Open sends main the bot and the
  // card's id (main opens the url it validated).
  const cardsApi = window.ChatActions
  // Voice memos (voice-memo-view.js): one bubble per message, kept, so a
  // memo that is playing is never rebuilt by a poll.
  const memoApi = window.VoiceMemoView
  const memoNodes = new Map()
  function memoBubble (messageId, memo) {
    let node = memoNodes.get(messageId)
    if (!node) {
      const botId = layout.botId
      node = memoApi.memoNode(memo, document, { load: () => (typeof api.voiceMemo === 'function' ? api.voiceMemo(botId, messageId) : Promise.resolve(null)) })
      memoNodes.set(messageId, node)
    }
    return node
  }
  const openAction = (id) => api.openAction && layout.botId && api.openAction(layout.botId, id)
  const mdOptions = { onCopy: (text) => api.copy && api.copy(text), onLink: (href) => api.openLink && api.openLink(href) }
  const openAttachment = (url) => api.openAttachment && api.openAttachment(url)
  // The card under a link in a bubble (link-previews.js), both sides, once
  // the message is finished; main asks the server. A card arriving below
  // the words keeps the list at the bottom when it was there.
  const previews = window.LinkPreviews && typeof api.linkPreview === 'function'
    ? window.LinkPreviews.createLinkPreviews({
      fetch: (url) => api.linkPreview(url),
      doc: document,
      onLink: mdOptions.onLink,
      onChange: (row) => {
        const box = row.nextElementSibling
        const gap = messagesEl.scrollHeight - messagesEl.scrollTop - messagesEl.clientHeight
        if (box && gap - box.offsetHeight < 40) followMessages()
      },
    })
    : null

  const el = (tag, className, text) => {
    const node = document.createElement(tag)
    if (className) node.className = className
    if (text !== undefined) node.textContent = text
    return node
  }

  // Share screen mounts into the composer's tools slot only when it is
  // offered (the server takes screenshots); otherwise the slot stays empty
  // and takes no room.
  const toolsSlot = $('[data-slot="composer-tools"]', composer)
  const screenButton = (() => {
    const button = el('button', 'composer-tool btn-screen')
    button.type = 'button'
    button.dataset.action = 'share-screen'
    button.setAttribute('aria-label', 'Share screen')
    button.title = 'Share screen'
    const ns = 'http://www.w3.org/2000/svg'
    const svg = document.createElementNS(ns, 'svg')
    svg.setAttribute('viewBox', '0 0 20 20')
    svg.setAttribute('width', '18')
    svg.setAttribute('height', '18')
    svg.setAttribute('aria-hidden', 'true')
    svg.setAttribute('focusable', 'false')
    const rect = document.createElementNS(ns, 'rect')
    for (const [k, v] of Object.entries({ x: '2.5', y: '3.5', width: '15', height: '10', rx: '1.8', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.5' })) rect.setAttribute(k, v)
    const stand = document.createElementNS(ns, 'path')
    for (const [k, v] of Object.entries({ d: 'M7 16.5h6M10 13.5v3', stroke: 'currentColor', 'stroke-width': '1.5', 'stroke-linecap': 'round' })) stand.setAttribute(k, v)
    svg.append(rect, stand)
    button.append(svg)
    return button
  })()

  // The bot's avatar — the web app's animated CFA face, its picture, or its
  // initials (src/avatar-render.js decides, and swaps states in place).
  const avatars = window.CfaAvatar
  const paintAvatar = (node, bot) => avatars.paint(node, bot)
  const inkFor = avatars.inkFor
  avatars.watch(window, document)
  if (typeof api.onAvatarCss === 'function') api.onAvatarCss((payload) => avatars.applyCss(document, payload && payload.css))

  // The web app's chat tokens (main fetched and checked them, chat-tokens.js),
  // adopted after widget.css so they override its bundled values. A
  // constructed sheet: nothing for the CSP to allow.
  let chatSheet = null
  function applyChatCss (text) {
    if (typeof text !== 'string' || typeof CSSStyleSheet !== 'function' || !('adoptedStyleSheets' in document)) return
    try {
      if (!chatSheet) {
        chatSheet = new CSSStyleSheet()
        document.adoptedStyleSheets = [...document.adoptedStyleSheets, chatSheet]
      }
      chatSheet.replaceSync(text)
    } catch {}
  }
  if (typeof api.onChatCss === 'function') api.onChatCss((payload) => applyChatCss(payload && payload.css))

  const botById = (id) => view.bots.find((b) => b.id === id)

  // --- The dock ------------------------------------------------------------

  const buttons = new Map()

  function renderDock () {
    const ids = view.bots.map((b) => b.id)
    for (const [id, button] of buttons) {
      if (!ids.includes(id)) {
        button.remove()
        buttons.delete(id)
      }
    }
    view.bots.forEach((bot, index) => {
      let button = buttons.get(bot.id)
      if (!button) {
        button = el('button', 'dock-bot')
        button.type = 'button'
        button.dataset.botId = bot.id
        button.append(el('span', 'avatar'))
        // A click opens the seat's recents card; a double-click or an
        // Option-click goes straight to the latest chat (the second click of
        // a double-click turns the card that just opened into the chat).
        // Enter / Space on a focused seat is a click (detail 0): the card.
        button.addEventListener('click', (event) => {
          if (event.detail > 2) return
          if (event.detail === 2 || event.altKey || typeof api.recents !== 'function') return api.open(bot.id)
          api.recents(bot.id, seatCentre(button))
        })
        // Haptics (main's haptics.js): a tick on entering a seat.
        if (typeof api.haptic === 'function') {
          button.addEventListener('mouseenter', () => api.haptic('hover', bot.id))
          button.addEventListener('mouseleave', () => api.haptic('leave', bot.id))
        }
        button.addEventListener('contextmenu', (event) => {
          event.preventDefault()
          api.contextMenu(bot.id)
        })
        buttons.set(bot.id, button)
      }
      if (botsEl.children[index] !== button) botsEl.insertBefore(button, botsEl.children[index] || null)
      paintAvatar(button.firstChild, bot)
      button.dataset.mood = bot.mood
      button.toggleAttribute('data-paused', Boolean(bot.paused))
      button.classList.toggle('is-focused', bot.id === view.focused_bot_id)
      paintBadge(button, bot)
      button.title = `${bot.name} — ${bot.label}`
      // What a screen reader says: the name, the state, and the badge (which
      // is hidden from it): "Max, Questions, 2 need you".
      const needs = Math.max(0, Math.trunc(Number(bot.needs_count)) || 0)
      button.setAttribute('aria-label', `${bot.name}, ${bot.label}${needs ? `, ${needs} ${needs === 1 ? 'needs' : 'need'} you` : ''}`)
    })
    const activity = window.DockShape.rimActivity(view.bots)
    if (dock.dataset.activity !== activity) dock.dataset.activity = activity
    markOverflow()
    reportLayout()
  }

  // Waiting: an orange count (or dot); a fresh reply: a blue dot.
  // The seat's jelly badge (jelly-badge.js): the count, "?" or "!" on the
  // face's corner, or the working dots under it; it animates its own changes.
  function paintBadge (button, bot) {
    let slot = button.querySelector('.jelly-slot')
    if (!slot) {
      slot = el('span', 'jelly-slot')
      slot.setAttribute('aria-hidden', 'true')
      button.append(slot)
    }
    window.CmaJellyBadge.paint(slot, window.CmaJellyBadge.forBot(bot))
  }

  addButton.addEventListener('click', () => api.picker())

  // --- The workspace mark --------------------------------------------------

  function renderWorkspace () {
    const ws = view.workspace
    workspaceButton.hidden = !ws
    if (!ws) return
    const mark = workspaceButton.firstChild
    const key = [ws.id, ws.mark.initials, ws.mark.color, ws.mark.shape, ws.mark.logo_url].join('|')
    if (mark.dataset.key !== key) {
      mark.dataset.key = key
      mark.dataset.shape = ws.mark.shape || 'rounded'
      mark.style.background = ws.mark.color || ''
      mark.style.color = ws.mark.color ? inkFor(ws.mark.color) : ''
      mark.textContent = ''
      if (ws.mark.logo_url) {
        const img = new Image()
        img.alt = ''
        img.referrerPolicy = 'no-referrer'
        img.draggable = false
        img.onerror = () => { mark.textContent = ws.mark.initials }
        img.src = ws.mark.logo_url
        mark.append(img)
      } else {
        mark.textContent = ws.mark.initials
      }
    }
    workspaceButton.disabled = ws.count < 2
    workspaceButton.title = ws.count < 2 ? ws.name : `${ws.name} — switch workspace`
    workspaceButton.setAttribute('aria-label', workspaceButton.title)
  }

  workspaceButton.addEventListener('click', () => {
    if (workspaceButton.disabled) return
    api.workspaceMenu()
  })

  // --- The "+" picker ------------------------------------------------------

  function renderPicker () {
    const q = pickerQuery.value.trim().toLowerCase()
    const bots = (view.candidates || []).filter((b) => !q || b.name.toLowerCase().includes(q))
    pickerList.textContent = ''
    pickerQuery.disabled = Boolean(view.dock_full)
    if (view.dock_full) {
      pickerList.append(el('li', 'messages-empty', `The dock holds up to ${view.max_pinned} bots. Remove one (right-click it) to add another.`))
      return
    }
    if (!bots.length) {
      pickerList.append(el('li', 'messages-empty', view.candidates?.length ? 'No bots match.' : 'Every bot is already in the dock.'))
      return
    }
    for (const bot of bots) {
      const li = el('li')
      const button = el('button', 'picker-item')
      button.type = 'button'
      const avatar = el('span', 'avatar')
      paintAvatar(avatar, bot)
      const name = el('span', 'picker-name')
      name.append(el('strong', '', bot.name), el('span', 'muted', bot.label))
      button.append(avatar, name)
      if (bot.needs_count > 0) button.append(el('span', 'picker-count', String(bot.needs_count)))
      button.addEventListener('click', () => api.pin(bot.id))
      li.append(button)
      pickerList.append(li)
    }
  }

  pickerQuery.addEventListener('input', renderPicker)
  pickerQuery.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      const first = pickerList.querySelector('.picker-item')
      if (first) first.click()
    }
  })

  // --- Hit rects: where the window takes the mouse -------------------------

  let reportQueued = false
  function reportLayout () {
    if (reportQueued) return
    reportQueued = true
    requestAnimationFrame(() => {
      reportQueued = false
      // Tucked (hide when not in use): only the strip at the edge. Out: the
      // live areas; the shelf yields while a panel is open (hidden by the
      // CSS), so it takes no clicks then either.
      const rects = (tucked ? [barEl] : [dock, popover, picker, shelfEl, recentsEl])
        .filter((node) => !node.hidden && !(node === shelfEl && layout.expanded))
        .map((node) => {
          const r = node.getBoundingClientRect()
          return { x: r.left, y: r.top, width: r.width, height: r.height }
        })
      // The dock plus room for its shadow above and below.
      api.reportHitRects(rects, Math.ceil(dock.offsetHeight + SHADOW_TOP + SHADOW_BOTTOM))
    })
  }

  // --- The dock's shape ----------------------------------------------------
  // One filled outline (dock-shape.js) sized to the dock, its fillets and
  // corners from the tokens; redrawn only when the dock's size changes.

  const shapeSvg = $('[data-role="shape"]', dock)
  const shapeFill = $('[data-role="fill"]', dock)
  const shapeRim = $('[data-role="rim"]', dock)
  let shapeKey = ''
  const tokenPx = (name, fallback) => {
    const v = parseFloat(getComputedStyle(document.documentElement).getPropertyValue(name))
    return Number.isFinite(v) ? v : fallback
  }

  function drawShape () {
    const w = dock.offsetWidth
    const h = dock.offsetHeight
    const fillet = tokenPx('--dock-fillet', 14)
    const corner = tokenPx('--dock-corner', 22)
    const key = `${w}x${h}:${fillet}:${corner}`
    if (!w || !h || key === shapeKey) return
    shapeKey = key
    shapeSvg.setAttribute('viewBox', `0 0 ${w} ${h}`)
    shapeFill.setAttribute('d', window.DockShape.dockPath(w, h, { fillet, corner }))
    shapeRim.setAttribute('x', String(w - 2))
    shapeRim.setAttribute('y', '0')
    shapeRim.setAttribute('height', String(h))
  }

  // The seat column scrolls past seven; it fades out at the end with more.
  function markOverflow () {
    const above = botsEl.scrollTop > 1
    const below = botsEl.scrollTop + botsEl.clientHeight < botsEl.scrollHeight - 1
    const more = above && below ? 'both' : above ? 'above' : below ? 'below' : ''
    if ((botsEl.dataset.more || '') !== more) {
      if (more) botsEl.dataset.more = more
      else delete botsEl.dataset.more
    }
  }
  botsEl.addEventListener('scroll', markOverflow, { passive: true })

  if (typeof ResizeObserver === 'function') {
    const observer = new ResizeObserver(reportLayout)
    observer.observe(dock)
    new ResizeObserver(() => { drawShape(); markOverflow() }).observe(dock)
    observer.observe(popover)
    observer.observe(picker)
    observer.observe(recentsEl)
  }

  // --- Dragging the dock anywhere ------------------------------------------
  // Press anywhere on the dock and move: main moves the window and snaps it
  // to the nearer side edge on release. A tap stays a click on the bot, the
  // "+" or the workspace mark (drag-gesture.js tells them apart).

  // The feel (dock-shape.js, motion.js): while dragged, the dock's shape
  // stretches toward where it is going (up to 12px, from the pointer's
  // speed, sprung 300/30) and its seats lag behind by 0.3 of that; let go,
  // it wobbles back (210/13). The faces never scale, only the outline.
  // Off under reduced motion.
  const Motion = window.Motion
  const ED = window.EdgeDrag
  const reducedMotion = () => Motion.prefersReducedMotion(window)
  const bodyEl = $('.dock-body', dock)
  const samples = []
  let feelFrame = null
  const stretch = Motion.createSpring({
    value: 0,
    spring: 'stretch',
    reduced: false, // the stretch is simply never started under reduced motion
    onUpdate: (v) => applyStretch(v),
  })

  function applyStretch (v) {
    const st = ED.stretchStyle(v, dock.offsetHeight)
    dock.style.setProperty('--stretch-scale', String(st.scale))
    dock.style.setProperty('--stretch-origin', st.origin === 'start' ? '0%' : '100%')
    bodyEl.style.transform = st.lag ? `translateY(${st.lag.toFixed(2)}px)` : ''
  }

  // While dragging: aim the stretch at the pointer's current speed, every
  // frame (so it relaxes when the pointer stops).
  function feelTick () {
    feelFrame = requestAnimationFrame(feelTick)
    stretch.setTarget(ED.stretchFor(ED.velocity(samples, performance.now())))
  }

  function onDragPhase (phase, screenY) {
    if (phase === 'move') {
      samples.push({ t: performance.now(), v: screenY })
      if (samples.length > 12) samples.shift()
    }
  }

  function onDragChange (on) {
    document.documentElement.toggleAttribute('data-dragging', on)
    if (on) clearShelf()
    dragOn = on
    autoHideCheck()
    samples.length = 0
    if (feelFrame !== null) cancelAnimationFrame(feelFrame)
    feelFrame = null
    if (reducedMotion()) return stretch.jump(0)
    if (on) {
      stretch.setSpring(ED.SPRINGS.stretch)
      feelFrame = requestAnimationFrame(feelTick)
    } else {
      // Let go: wobble back to rest, carrying the stretch's velocity.
      stretch.setSpring(ED.SPRINGS.release)
      stretch.setTarget(0)
    }
  }

  window.DragGesture.attach(dock, (phase, x, y) => {
    api.drag(phase, x, y)
    onDragPhase(phase, y)
  }, { onDragChange })

  // Moving across to the other edge: tuck out of this one (160ms, into the
  // screen edge), then — main moves the window — bud in on the new one
  // (SOFT). Reduced motion: it just moves.
  const TUCK_PX = 72
  let tuckAnim = null
  function tuck () {
    if (reducedMotion() || typeof dock.animate !== 'function') return
    const dir = layout.side === 'left' ? -1 : 1
    tuckAnim?.cancel()
    tuckAnim = dock.animate([{ transform: 'translateX(0)' }, { transform: `translateX(${dir * TUCK_PX}px)` }], { duration: 160, easing: 'cubic-bezier(0.5, 0, 0.75, 0)', fill: 'forwards' })
  }
  function budIn (sideNow) {
    tuckAnim?.cancel()
    tuckAnim = null
    const dir = sideNow === 'left' ? -1 : 1
    Motion.animateSpring(dock, 'soft', { from: dir * TUCK_PX, to: 0, format: (v) => (v ? `translateX(${v}px)` : 'none') })
  }

  // Opening, the window has just widened: wait a frame (at most 250ms) so
  // the bigger window is on screen before the panel animates into it.
  function armPanel (panel) {
    panel.setAttribute('data-arming', '')
    let done = false
    const go = () => {
      if (done) return
      done = true
      panel.removeAttribute('data-arming')
    }
    requestAnimationFrame(() => requestAnimationFrame(go))
    setTimeout(go, 250)
  }

  // Closing, the window stays wide: the panel animates out, then hides.
  function closePanel (panel) {
    if (panel.hidden) return
    const reduced = reducedMotion()
    const frames = reduced
      ? [{ opacity: 1 }, { opacity: 0 }]
      : [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: `translateX(${layout.side === 'left' ? -8 : 8}px) scale(0.98)` }]
    if (typeof panel.animate !== 'function') { panel.hidden = true; return }
    const anim = panel.animate(frames, { duration: reduced ? 150 : 200, easing: 'cubic-bezier(0.5, 0, 0.75, 0)', fill: 'forwards' })
    panel.dataset.closing = ''
    anim.finished.then(() => {
      if (!('closing' in panel.dataset)) return
      delete panel.dataset.closing
      panel.hidden = true
      anim.cancel()
      reportLayout()
    }, () => {})
  }

  // --- A response arrived: the seat's nudge and the finished-work shelf --
  // The seat springs 1 → 1.10 → 1 (snappy; nothing under reduced motion);
  // the jelly badge enters or bumps on its own (the state says so).
  function nudgeSeat (botId) {
    const button = buttons.get(botId)
    if (!button || reducedMotion() || typeof button.animate !== 'function') return
    const { values, duration } = Motion.sample('snappy', { from: 1, to: 1, velocity: 1 })
    const peak = Math.max(...values.map((v) => v - 1)) || 1
    const frames = values.map((v) => ({ transform: `scale(${(1 + ((v - 1) / peak) * 0.1).toFixed(4)})` }))
    frames[frames.length - 1] = { transform: 'scale(1)' }
    button.animate(frames, { duration, easing: 'linear' })
  }

  // The shelf: up to three pills (then "N more"), each a bot's face, an
  // icon (a message or a file) and its label; it drips out (560ms, from
  // scale .6, transparent, 32px toward the edge, overshooting), lives 8s —
  // hovering the dock or the shelf pauses that, with 600ms more once the
  // pointer leaves — and leaves (300ms, fading 24px toward the edge).
  // Clicking one opens that chat. Main widens the window while the shelf
  // is out (api.shelf). Reduced motion: it fades.
  const shelfEl = $('#shelf')
  const shelfList = $('[data-role="shelf-list"]', shelfEl)
  const SHELF_LIFE = 8000
  const SHELF_GRACE = 600
  const SHELF_SHOWN = 3
  const SHELF_INSET = 22 // level with the first seat
  // Our own icons, drawn as SVG nodes (nothing is set as HTML here).
  const ICON_PATHS = {
    message: 'M3.5 3h9A1.5 1.5 0 0 1 14 4.5v5a1.5 1.5 0 0 1-1.5 1.5H8l-3 2.5V11H3.5A1.5 1.5 0 0 1 2 9.5v-5A1.5 1.5 0 0 1 3.5 3Z',
    file: 'M4.5 1.75h4.75L12.5 5v8.25a1 1 0 0 1-1 1h-7a1 1 0 0 1-1-1V2.75a1 1 0 0 1 1-1Z M9 1.9V5.25h3.3',
  }
  function iconNode (kind) {
    const NS = 'http://www.w3.org/2000/svg'
    const svg = document.createElementNS(NS, 'svg')
    svg.setAttribute('viewBox', '0 0 16 16')
    svg.setAttribute('width', '16')
    svg.setAttribute('height', '16')
    svg.setAttribute('aria-hidden', 'true')
    svg.setAttribute('focusable', 'false')
    const path = document.createElementNS(NS, 'path')
    path.setAttribute('d', ICON_PATHS[kind] || ICON_PATHS.message)
    path.setAttribute('fill', 'none')
    path.setAttribute('stroke', 'currentColor')
    path.setAttribute('stroke-width', '1.4')
    path.setAttribute('stroke-linejoin', 'round')
    svg.append(path)
    return svg
  }
  let shelfItems = [] // { botId, name, label, kind, el, remaining, startedAt, timer, leaving }
  let shelfHover = false
  let moreEl = null
  let shelfReported = false

  const towardEdge = () => (document.documentElement.dataset.side === 'left' ? -1 : 1)

  function reportShelf (open) {
    if (open === shelfReported) return
    shelfReported = open
    if (typeof api.shelf === 'function') api.shelf(open)
    autoHideCheck() // pills out: the dock is in use
  }

  function shelfArrive (a) {
    const name = typeof a.name === 'string' ? a.name : ''
    const label = typeof a.label === 'string' && a.label ? a.label : 'New message'
    const kind = a.kind === 'file' ? 'file' : 'message'
    const conversationId = typeof a.conversation_id === 'string' && a.conversation_id ? a.conversation_id : null
    const same = shelfItems.find((i) => i.botId === a.bot_id && !i.leaving)
    if (same) {
      Object.assign(same, { name, label, kind, conversationId })
      paintPill(same)
      restartLife(same)
      return
    }
    shelfItems.push({ botId: a.bot_id, name, label, kind, conversationId, el: null, remaining: SHELF_LIFE, startedAt: 0, timer: null, leaving: false })
    // Ask for the room first; enter once the wider window is up (a frame,
    // at most 250ms).
    const wasOpen = shelfReported
    reportShelf(true)
    if (wasOpen) renderShelf()
    else {
      let done = false
      const go = () => { if (!done) { done = true; renderShelf() } }
      requestAnimationFrame(() => requestAnimationFrame(go))
      setTimeout(go, 250)
    }
  }

  function paintPill (item) {
    const bot = botById(item.botId) || { id: item.botId, name: item.name }
    const button = item.el
    paintAvatar(button.querySelector('.avatar'), bot)
    const icon = button.querySelector('.shelf-icon')
    if (icon.dataset.kind !== item.kind) {
      icon.dataset.kind = item.kind
      icon.replaceChildren(iconNode(item.kind))
    }
    const text = item.label
    button.querySelector('.shelf-label').textContent = text
    button.title = `${item.name || bot.name}: ${text}`
    button.setAttribute('aria-label', `${item.name || bot.name}: ${text}. Open the chat.`)
  }

  function makePill (item) {
    const li = el('li')
    const button = el('button', 'shelf-pill')
    button.type = 'button'
    button.append(el('span', 'avatar'), el('span', 'shelf-icon'), el('span', 'shelf-label'))
    button.addEventListener('click', () => {
      // The conversation it arrived in, pinned (main checks it is the one it
      // saw); otherwise the bot's quick chat.
      if (item.conversationId && typeof api.openThread === 'function') api.openThread(item.botId, item.conversationId)
      else api.open(item.botId)
      removeItem(item)
    })
    li.append(button)
    item.el = button
    item.li = li
    paintPill(item)
    return li
  }

  function startLife (item) {
    if (item.timer || item.leaving || shelfHover) return
    item.startedAt = Date.now()
    item.timer = setTimeout(() => { item.timer = null; removeItem(item) }, Math.max(0, item.remaining))
  }
  function pauseLife (item) {
    if (!item.timer) return
    clearTimeout(item.timer)
    item.timer = null
    item.remaining -= Date.now() - item.startedAt
  }
  function restartLife (item) {
    pauseLife(item)
    item.remaining = SHELF_LIFE
    startLife(item)
  }

  function renderShelf () {
    const shown = shelfItems.filter((i) => !i.leaving).slice(0, SHELF_SHOWN)
    for (const item of shown) {
      if (item.li) continue
      const li = makePill(item)
      shelfList.insertBefore(li, moreEl ? moreEl.parentNode : null)
      enterPill(item.el)
      startLife(item)
    }
    const extra = shelfItems.filter((i) => !i.leaving).length - shown.length
    if (extra > 0) {
      if (!moreEl) {
        const li = el('li')
        moreEl = el('span', 'shelf-pill shelf-more')
        li.append(moreEl)
        shelfList.append(li)
      }
      moreEl.textContent = `${extra} more`
    } else if (moreEl) {
      moreEl.parentNode.remove()
      moreEl = null
    }
    shelfEl.hidden = shelfItems.length === 0
    if (!shelfItems.length) reportShelf(false)
    reportLayout()
  }

  function enterPill (button) {
    if (typeof button.animate !== 'function') return
    if (reducedMotion()) return button.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 150 })
    const dx = 32 * towardEdge()
    button.animate([
      { opacity: 0, transform: `translateX(${dx}px) scale(0.6)` },
      { opacity: 1, transform: 'none' },
    ], { duration: 560, easing: 'cubic-bezier(0.34, 1.56, 0.64, 1)' })
  }

  function removeItem (item) {
    if (item.leaving) return
    item.leaving = true
    pauseLife(item)
    const finish = () => {
      shelfItems = shelfItems.filter((i) => i !== item)
      if (item.li) item.li.remove()
      renderShelf()
    }
    if (!item.el || typeof item.el.animate !== 'function') return finish()
    const frames = reducedMotion()
      ? [{ opacity: 1 }, { opacity: 0 }]
      : [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: `translateX(${24 * towardEdge()}px)` }]
    const a = item.el.animate(frames, { duration: reducedMotion() ? 150 : 300, easing: 'cubic-bezier(0.5, 0, 0.75, 0)', fill: 'forwards' })
    a.finished.then(finish, finish)
    renderShelf() // the next one in line comes in as this one goes
  }

  function clearShelf () {
    for (const item of shelfItems) pauseLife(item)
    shelfItems = []
    shelfList.textContent = ''
    moreEl = null
    shelfEl.hidden = true
    reportShelf(false)
  }

  // Hovering the dock or the shelf holds every pill; once the pointer has
  // been off both for 600ms, their clocks run on from where they stopped
  // (so they still leave oldest first).
  let graceTimer = null
  function setShelfHover (on) {
    clearTimeout(graceTimer)
    graceTimer = null
    if (on) {
      if (shelfHover) return
      shelfHover = true
      for (const item of shelfItems) pauseLife(item)
      return
    }
    if (!shelfHover) return
    graceTimer = setTimeout(() => {
      graceTimer = null
      shelfHover = false
      for (const item of shelfItems) startLife(item)
    }, SHELF_GRACE)
  }
  let hoverDock = false
  let hoverShelf = false
  // Away — the screen locked or asleep, the window hidden or covered
  // (ambient-view.js: data-ambient="paused") — the pills hold as if hovered,
  // so finished work isn't missed while nobody is looking.
  let away = false
  const syncHover = () => { setShelfHover(hoverDock || hoverShelf || away); autoHideCheck() }
  if (typeof MutationObserver === 'function') {
    new MutationObserver(() => {
      const now = document.documentElement.dataset.ambient === 'paused'
      if (now === away) return
      away = now
      syncHover()
    }).observe(document.documentElement, { attributes: true, attributeFilter: ['data-ambient'] })
  }
  dock.addEventListener('pointerenter', () => { hoverDock = true; syncHover() })
  dock.addEventListener('pointerleave', () => { hoverDock = false; syncHover() })
  shelfEl.addEventListener('pointerenter', () => { hoverShelf = true; syncHover() })
  shelfEl.addEventListener('pointerleave', () => { hoverShelf = false; syncHover() })

  // --- Hide when not in use -------------------------------------------------
  // With the pref on (main sends it as view.auto_hide), once nothing has
  // used the dock for 900ms it tucks 90px into its edge on the tuck spring
  // (auto-hide.js has the rules), leaving a 3px strip flush to the edge;
  // only the strip then takes the mouse. Hovering the strip (or anything
  // else using the dock: a chat or card opening, a drag, finished-work
  // pills, keyboard focus) slides it straight back out. A new question
  // while tucked sends an amber wash up the strip, which stays amber while
  // anyone waits. Reduced motion: it jumps, and the wash is just the colour.

  const AH = window.AutoHide
  const stripEl = $('#dock-strip')
  const washEl = $('[data-role="strip-wash"]', stripEl)
  const barEl = $('[data-role="strip-bar"]', stripEl)
  let hoverStrip = false
  let dockFocused = false
  let dragOn = false
  let hideTimer = null
  let tucked = false // where the dock is headed: tucked, or out
  let waitingBefore = null

  const hideSpring = Motion.createSpring({
    value: 0,
    spring: AH.SPRING,
    reduced: () => reducedMotion(),
    onUpdate: (v) => {
      const dir = towardEdge()
      dock.style.translate = Math.abs(v) < 0.01 ? '' : `${(dir * v).toFixed(2)}px 0`
    },
  })

  function autoHideState () {
    return {
      enabled: view.auto_hide === true,
      hover: hoverDock || hoverShelf || hoverStrip,
      expanded: Boolean(layout.expanded),
      dragging: dragOn,
      shelf: shelfItems.length > 0,
      focused: dockFocused,
    }
  }

  function placeStrip () {
    stripEl.style.top = `${dock.offsetTop}px`
    stripEl.style.height = `${dock.offsetHeight}px`
  }

  function setTucked (on) {
    if (on === tucked) return
    tucked = on
    placeStrip()
    document.documentElement.toggleAttribute('data-tucked', on)
    stripEl.hidden = !on
    if (on) hoverStrip = false
    hideSpring.setTarget(on ? AH.TUCK_PX : 0)
    reportLayout()
  }

  // Asked after anything that might change whether the dock is in use.
  function autoHideCheck () {
    if (AH.shouldHide(autoHideState())) {
      if (!tucked && hideTimer === null) {
        hideTimer = setTimeout(() => {
          hideTimer = null
          if (AH.shouldHide(autoHideState())) setTucked(true)
        }, AH.HIDE_DELAY_MS)
      }
      return
    }
    clearTimeout(hideTimer)
    hideTimer = null
    setTucked(false)
  }

  function washStrip () {
    if (!tucked || reducedMotion() || typeof washEl.animate !== 'function') return
    washEl.animate([
      { transform: 'translateY(100%)', opacity: 0 },
      { transform: 'translateY(30%)', opacity: 1, offset: 0.35 },
      { transform: 'translateY(-100%)', opacity: 0 },
    ], { duration: AH.WASH_MS, easing: 'cubic-bezier(0.2, 0, 0, 1)' })
  }

  function autoHideOnState () {
    const now = AH.waitingIds(view.bots)
    const fresh = AH.newQuestions(waitingBefore, view.bots)
    waitingBefore = now
    stripEl.toggleAttribute('data-waiting', now.size > 0)
    if (fresh.length) washStrip()
    autoHideCheck()
  }

  barEl.addEventListener('pointerenter', () => { hoverStrip = true; autoHideCheck() })
  barEl.addEventListener('pointerleave', () => { hoverStrip = false; autoHideCheck() })
  dock.addEventListener('focusin', () => { dockFocused = true; autoHideCheck() })
  dock.addEventListener('focusout', (event) => {
    dockFocused = Boolean(event.relatedTarget && dock.contains(event.relatedTarget))
    autoHideCheck()
  })

  // --- A seat's recents card -----------------------------------------------
  // Its last chats (main fetched and checked them, widget-threads.js), in a
  // card that buds out of the seat (recents-card.js has the maths) and is
  // joined to the dock by a short bridge. A row, or "New chat", opens the
  // quick chat; "Open in app" the bot in the main window. Arrows move
  // between rows, Enter opens one, Esc closes the card.

  const RC = window.RecentsCard
  const cardEl = $('[data-role="card"]', recentsEl)
  const bridgeEl = $('[data-role="bridge"]', recentsEl)
  const bridgePathEl = $('[data-role="bridge-path"]', recentsEl)
  const recentsList = $('[data-role="recents-list"]', recentsEl)
  let threads = { bot_id: null, threads: [] }
  let card = null // what the open card shows: { botId, top, height, seat }
  let cardAnims = []
  let cardClosing = false
  let cardArm = null

  // The seat's centre, px down the dock window as it is collapsed (the
  // window's top is the dock's, there).
  function seatCentre (button) {
    const r = button.getBoundingClientRect()
    return Math.round(r.top + r.height / 2 - (layout.dockTop || 0))
  }

  const cardWidth = () => tokenPx('--recents-width', 288)
  const cardGap = () => tokenPx('--recents-gap', 10)
  // From the card's dock-side seat circle to the seat itself, across the gap.
  const budTravel = () => RC.SEAT / 2 + cardGap() + tokenPx('--dock-pad', 8) + tokenPx('--dock-seat', 40) / 2

  const rowsOf = () => [...recentsList.querySelectorAll('.recents-row')]

  function renderRecentsHead () {
    const bot = botById(card ? card.botId : threads.bot_id)
    if (!bot) return
    setText($('[data-role="recents-name"]', recentsEl), bot.name)
    setText($('[data-role="recents-status"]', recentsEl), bot.label)
    recentsList.setAttribute('aria-label', `Recent chats with ${bot.name}`)
  }

  function renderThreads () {
    const active = document.activeElement && document.activeElement.closest ? document.activeElement.closest('.recents-row') : null
    const activeId = active ? active.dataset.threadId : null
    recentsList.textContent = ''
    const now = Date.now()
    threads.threads.forEach((t, i) => {
      const row = el('li', `recents-row${t.unread ? ' is-unread' : ''}`)
      row.id = `recents-row-${i}`
      row.setAttribute('role', 'option')
      row.setAttribute('aria-selected', 'false')
      row.tabIndex = -1
      row.dataset.threadId = t.id
      const time = el('time', 'recents-time', RC.relativeTime(t.updated_at, now))
      if (t.updated_at) {
        time.dateTime = t.updated_at
        time.title = RC.fullTime(t.updated_at)
      }
      const dot = el('span', 'recents-dot')
      dot.setAttribute('aria-hidden', 'true')
      row.append(el('span', 'recents-title', t.title), time, el('span', 'recents-preview', t.preview), dot)
      row.setAttribute('aria-label', [t.title, t.preview, t.updated_at ? RC.fullTime(t.updated_at) : '', t.unread ? 'unread' : ''].filter(Boolean).join(', '))
      row.addEventListener('click', () => openThread(t.id))
      row.addEventListener('focus', () => selectRow(row))
      recentsList.append(row)
    })
    renderRecentsHead()
    const again = activeId && rowsOf().find((r) => r.dataset.threadId === activeId)
    if (again) again.focus({ preventScroll: true })
  }

  function selectRow (row) {
    for (const r of rowsOf()) r.setAttribute('aria-selected', r === row ? 'true' : 'false')
    recentsList.setAttribute('aria-activedescendant', row.id)
  }

  function focusRow (index) {
    const rows = rowsOf()
    if (!rows.length) return
    const row = rows[Math.max(0, Math.min(rows.length - 1, index))]
    row.focus({ preventScroll: true })
  }

  // Opens the quick chat pinned to that conversation (main checks the row
  // is one it sent, and opens it in the app if the server can't pin).
  function openThread (threadId) {
    if (!card) return
    if (typeof api.openThread === 'function') api.openThread(card.botId, threadId)
    else api.open(card.botId)
  }

  recentsList.addEventListener('keydown', (event) => {
    const rows = rowsOf()
    const at = rows.indexOf(document.activeElement)
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      focusRow(at < 0 ? 0 : at + (event.key === 'ArrowDown' ? 1 : -1))
    } else if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault()
      focusRow(event.key === 'Home' ? 0 : rows.length - 1)
    } else if ((event.key === 'Enter' || event.key === ' ') && at >= 0) {
      event.preventDefault()
      rows[at].click()
    }
  })

  recentsEl.addEventListener('click', (event) => {
    const action = event.target.closest('[data-action]')?.dataset.action
    if (!card) return
    if (action === 'new-chat') {
      if (typeof api.openThread === 'function') api.openThread(card.botId, null)
      else api.open(card.botId)
    }
    if (action === 'recents-open-in-app') api.openInApp(card.botId)
  })

  function stopCardAnims () {
    for (const a of cardAnims) a.cancel()
    cardAnims = []
  }

  // Size and place the card and its bridge for a layout from main.
  function placeCard (next) {
    recentsEl.style.top = `${next.cardTop}px`
    recentsEl.style.height = `${next.cardHeight}px`
    const seat = next.seatY - next.cardTop
    const half = RC.BRIDGE_NECK / 2 + RC.BRIDGE_FILLET
    const centre = RC.bridgeCentre(seat, next.cardHeight)
    const gap = cardGap()
    bridgeEl.style.top = `${centre - half}px`
    bridgeEl.style.height = `${2 * half}px`
    bridgeEl.setAttribute('viewBox', `0 0 ${gap + 2} ${2 * half}`)
    bridgePathEl.setAttribute('d', RC.bridgePath(gap))
    return seat
  }

  // The bud: out of the seat on SOFT, the rows 30ms apart behind it.
  function playBud (seat, height) {
    stopCardAnims()
    const reduced = reducedMotion()
    const side = layout.side === 'left' ? 'left' : 'right'
    const frames = RC.budFrames({ width: cardWidth(), height, seat, travel: budTravel(), side, reduced })
    if (typeof cardEl.animate !== 'function') return
    const timing = { duration: frames.duration, easing: 'linear', fill: 'backwards' }
    const cardAnim = cardEl.animate(frames.card, timing)
    cardAnims.push(cardAnim, bridgeEl.animate(frames.bridge, timing))
    rowsOf().forEach((row, i) => {
      const entrance = RC.rowEntrance(i, { side, reduced })
      if (entrance) cardAnims.push(row.animate(entrance.keyframes, entrance.options))
    })
    // Once it lands, the card's own style is its end state.
    const mine = cardAnims.slice()
    cardAnim.finished.then(() => { if (cardAnims[0] === mine[0]) stopCardAnims() }, () => {})
  }

  function showCard (next) {
    const opening = recentsEl.hidden || cardClosing || !card || card.botId !== next.botId
    cardClosing = false
    delete recentsEl.dataset.closing
    const seat = placeCard(next)
    card = { botId: next.botId, top: next.cardTop, height: next.cardHeight, seat }
    if (threads.bot_id === next.botId) renderRecentsHead()
    if (!opening) return
    stopCardAnims()
    recentsEl.hidden = false
    // The window has just widened: hold the card back a frame (at most
    // 250ms) so the bigger window is on screen before it buds.
    recentsEl.style.visibility = 'hidden'
    const arm = (cardArm = {})
    let done = false
    const go = () => {
      if (done || cardArm !== arm) return
      done = true
      recentsEl.style.visibility = ''
      if (recentsEl.hidden || cardClosing) return
      playBud(seat, next.cardHeight)
      focusRow(0)
    }
    requestAnimationFrame(() => requestAnimationFrame(go))
    setTimeout(go, 250)
  }

  // Back into the seat on CLOSE, in the still-wide window; then hidden.
  function closeCard () {
    if (recentsEl.hidden || cardClosing) return
    cardArm = null
    recentsEl.style.visibility = ''
    cardClosing = true
    recentsEl.dataset.closing = ''
    stopCardAnims()
    const seat = card ? card.seat : recentsEl.offsetHeight / 2
    const height = card ? card.height : recentsEl.offsetHeight
    const side = layout.side === 'left' ? 'left' : 'right'
    const frames = RC.budFrames({ width: cardWidth(), height, seat, travel: budTravel(), side, closing: true, reduced: reducedMotion() })
    const finish = () => {
      if (!cardClosing) return
      cardClosing = false
      delete recentsEl.dataset.closing
      stopCardAnims()
      recentsEl.hidden = true
      card = null
      reportLayout()
    }
    if (typeof cardEl.animate !== 'function') return finish()
    const timing = { duration: frames.duration, easing: 'linear', fill: 'forwards' }
    const anim = cardEl.animate(frames.card, timing)
    cardAnims.push(anim, bridgeEl.animate(frames.bridge, timing))
    anim.finished.then(finish, () => {})
  }

  function hideCard () {
    cardArm = null
    cardClosing = false
    delete recentsEl.dataset.closing
    stopCardAnims()
    recentsEl.style.visibility = ''
    recentsEl.hidden = true
    card = null
  }

  // --- The card ↔ chat morph (recents-card.js has the frames) -------------

  const isChat = (m) => m === 'chat' || m === 'thread'
  let morph = null // what is running: { kind: 'in' | 'back' | 'close', anims, clone }
  let lastThreadId = null // the row the chat grew out of, to land back on

  function stopMorph () {
    if (!morph) return
    for (const a of morph.anims) a.cancel()
    morph.clone?.remove()
    popover.classList.remove('is-morphing')
    morph = null
  }

  const panelSide = () => (layout.side === 'left' ? 'left' : 'right')
  const contentNodes = () => [...popover.children].filter((n) => !n.hidden)

  // A row opened: the card grows into the chat. The chat is laid out whole
  // in the card's place, clipped to the card, and grows on OPEN (height,
  // then width) under the card, which fades; the row's title flies to the
  // header; the chat's content fades in at 85%. Held a frame first, while
  // the window widens (at most 250ms).
  function morphIn (next) {
    stopMorph()
    const reduced = reducedMotion()
    const row = next.threadId ? rowsOf().find((r) => r.dataset.threadId === next.threadId) : null
    const fromEl = row && row.querySelector('.recents-title')
    const m = (morph = { kind: 'in', anims: [], clone: null })
    popover.classList.add('is-morphing')
    popover.style.visibility = 'hidden'
    let done = false
    const go = () => {
      if (done || morph !== m) return
      done = true
      popover.style.visibility = ''
      const finish = () => {
        if (morph !== m) return
        stopMorph()
        hideCard()
        compose.focus()
        reportLayout()
      }
      if (reduced || typeof popover.animate !== 'function') {
        const f = RC.morphFrames({ reduced: true })
        if (typeof popover.animate === 'function') m.anims.push(popover.animate(f.keyframes, { duration: f.duration, fill: 'backwards' }))
        recentsEl.hidden = true
        return m.anims[0] ? m.anims[0].finished.then(finish, () => {}) : finish()
      }
      const f = RC.morphFrames({ width: popover.offsetWidth, height: popover.offsetHeight, cardTop: next.cardTop - next.popoverTop, cardHeight: next.cardHeight, cardWidth: cardWidth(), side: panelSide() })
      const frame = popover.animate(f.keyframes, { duration: f.duration, easing: 'linear', fill: 'backwards' })
      m.anims.push(frame)
      const content = RC.contentFrames({ delay: f.contentDelay })
      for (const node of contentNodes()) m.anims.push(node.animate(content.keyframes, content.options))
      m.anims.push(recentsEl.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 150, easing: 'ease-out', fill: 'forwards' }))
      // The title's flight: a copy from the row to the header, landing as
      // the header fades in.
      const toEl = $('[data-role="head-name"]', popover)
      if (fromEl && toEl) {
        const from = fromEl.getBoundingClientRect()
        const to = toEl.getBoundingClientRect()
        const clone = el('span', 'morph-title', fromEl.textContent)
        const cs = getComputedStyle(fromEl)
        clone.style.left = `${from.left}px`
        clone.style.top = `${from.top}px`
        clone.style.font = cs.font
        clone.style.lineHeight = `${from.height}px`
        document.body.append(clone)
        m.clone = clone
        const flightMs = f.contentDelay + RC.CONTENT_MS
        m.anims.push(clone.animate(RC.flight(from, to, { fromSize: parseFloat(cs.fontSize), toSize: parseFloat(getComputedStyle(toEl).fontSize) }), { duration: flightMs, easing: RC.ROW_EASE, fill: 'forwards' }))
        m.anims.push(clone.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 80, delay: flightMs - 80, fill: 'forwards', composite: 'add' }))
      }
      frame.finished.then(finish, () => {})
    }
    requestAnimationFrame(() => requestAnimationFrame(go))
    setTimeout(go, 250)
  }

  // Back to the card: the chat shrinks into the card's place on CLOSE
  // (width, then height), its content going first; the card fades back in
  // on top as it lands. The window stays wide until main trims it.
  function backToCard (next) {
    if (morph && morph.kind === 'back') return placeCard(next)
    stopMorph()
    const seat = placeCard(next)
    card = { botId: next.botId, top: next.cardTop, height: next.cardHeight, seat }
    cardArm = null
    cardClosing = false
    recentsEl.hidden = false
    recentsEl.style.visibility = ''
    if (threads.bot_id === next.botId) renderRecentsHead()
    const threadId = lastThreadId
    const reduced = reducedMotion()
    const m = (morph = { kind: 'back', anims: [], clone: null })
    const finish = () => {
      if (morph !== m) return
      stopMorph()
      popover.hidden = true
      popover.classList.remove('is-thread')
      const row = threadId && rowsOf().find((r) => r.dataset.threadId === threadId)
      if (row) row.focus({ preventScroll: true })
      else focusRow(0)
      reportLayout()
    }
    if (popover.hidden || typeof popover.animate !== 'function') return finish()
    const f = RC.morphFrames({ width: popover.offsetWidth, height: popover.offsetHeight, cardTop: next.cardTop - next.popoverTop, cardHeight: next.cardHeight, cardWidth: cardWidth(), side: panelSide(), back: true, reduced })
    if (!reduced) popover.classList.add('is-morphing')
    const frame = popover.animate(f.keyframes, { duration: f.duration, easing: 'linear', fill: 'forwards' })
    m.anims.push(frame)
    const content = RC.contentFrames({ back: true, reduced })
    if (content) for (const node of contentNodes()) m.anims.push(node.animate(content.keyframes, content.options))
    m.anims.push(recentsEl.animate([{ opacity: 0 }, { opacity: 1 }], reduced ? { duration: f.duration, fill: 'backwards' } : { duration: 160, delay: Math.round(f.duration * 0.6), easing: 'ease-out', fill: 'backwards' }))
    frame.finished.then(finish, () => {})
  }

  // Closing the chat that grew out of the card: into the seat on CLOSE, in
  // the still-wide window; then hidden.
  function closeThread (next) {
    if (popover.hidden || (morph && morph.kind === 'close')) return
    stopMorph()
    hideCard()
    const m = (morph = { kind: 'close', anims: [], clone: null })
    popover.dataset.closing = ''
    const finish = () => {
      if (morph !== m) return
      stopMorph()
      delete popover.dataset.closing
      popover.hidden = true
      popover.classList.remove('is-thread')
      reportLayout()
    }
    if (typeof popover.animate !== 'function') return finish()
    const reduced = reducedMotion()
    const f = RC.budFrames({ width: popover.offsetWidth, height: popover.offsetHeight, seat: next.seatY - next.popoverTop, travel: budTravel(), side: panelSide(), closing: true, reduced })
    if (!reduced) popover.classList.add('is-morphing')
    const frame = popover.animate(f.card, { duration: f.duration, easing: 'linear', fill: 'forwards' })
    m.anims.push(frame)
    frame.finished.then(finish, () => {})
  }

  if (typeof api.onThreads === 'function') {
    api.onThreads((next) => {
      if (!next || typeof next.bot_id !== 'string' || !Array.isArray(next.threads)) return
      threads = next
      renderThreads()
    })
  }

  // --- The popover ---------------------------------------------------------

  // Only what changed is written: an unchanged string written again still
  // replaces the node's text node, and every state push (each feed refetch)
  // would repaint the head.
  const setText = (node, text) => { if (node.textContent !== text) node.textContent = text }

  // A chat grown out of the recents card: the row's title in the header
  // (it flew there), the bot under it, and the way back to the card.
  function renderHead () {
    const bot = botById(layout.botId)
    if (!bot) return
    const fromCard = layout.mode === 'thread'
    const title = fromCard && layout.threadTitle ? layout.threadTitle : null
    paintAvatar($('[data-role="head-avatar"]', popover), bot)
    window.CmaComposer.paintSend($('.composer-pill', composer), bot.avatar_color)
    setText($('[data-role="head-name"]', popover), title || bot.name)
    setText($('[data-role="head-state"]', popover), title ? `${bot.name} · ${bot.label}` : bot.label)
    const back = $('[data-action="back"]', popover)
    if (back.hidden === fromCard) back.hidden = !fromCard
    const placeholder = `Message ${bot.name}…`
    placeholderTyping.setHints([placeholder, `Ask ${bot.name} anything…`, `Reply to ${bot.name} or give a new task…`])
    if (compose.getAttribute('aria-label') !== placeholder) compose.setAttribute('aria-label', placeholder)
  }

  // The thread is patched, never rebuilt. Main re-sends the conversation on
  // every poll (5 s), every feed refetch and every reply; rebuilding the list
  // each time replayed every bubble's fade-in (.message's message-in), so the
  // whole thread blinked out and back as if the popover had reloaded. Now:
  //   * the rows (bubbles, time separators, the delivery line; their shape
  //     from chat-format.js) keep their nodes, keyed;
  //   * a new message is appended; nothing else is touched but the grouping
  //     classes of its neighbour and the delivery line;
  //   * a reply that grows (streams) patches its one text node in place;
  //   * an unchanged thread writes nothing at all;
  //   * messages the server's 20-message window slid past stay above it (up
  //     to MAX_THREAD), since they are still the thread — only a message
  //     gone from inside the window is removed;
  //   * the view sticks to the bottom when it was there, and otherwise
  //     stays put.
  const MAX_THREAD = 200
  // A screenshot sent with no text: the bubble's words (widget-chat.js gives
  // the server's copy of such a message the same body, so they match up).
  const SCREENSHOT_ONLY_BODY = 'Shared my screen'
  const rows = new Map() // row key -> <li>
  const stepsSig = new WeakMap() // the steps row -> what it shows
  let rowsBot = null // whose thread the rows are
  let thread = [] // the messages on screen, oldest first
  let outbox = [] // the user's sends not yet confirmed: { key, body, failed }
  let outboxSeq = 0
  let toBottom = true // the next render scrolls to the bottom regardless
  let statusRow = null
  let liveKey = null // the reply still being written (link previews wait)
  // The user's message a send answered beside the running work ("responded")
  // left last: the typing bubble ("Replying") shows until an assistant
  // message follows it.
  let replyingAfter = null

  // While the thread glides to its end (followMessages), it still counts as
  // at the bottom, so the next render keeps following.
  let followActive = false
  const nearBottom = () => followActive || messagesEl.scrollHeight - messagesEl.scrollTop - messagesEl.clientHeight < 40

  // Grok Bot incoming reply feel for the dock chat: instead of snapping
  // scrollTop = scrollHeight on each render, glide to the end over animation
  // frames (~30% of the remaining gap per 16ms). A reader who scrolled up
  // stops the glide and stays where they are.
  const FOLLOW_EASE = 0.3
  let followFrame = 0
  let followAt = 0
  let autoScrollTop = null
  function followStep (now) {
    followFrame = 0
    const target = Math.max(0, messagesEl.scrollHeight - messagesEl.clientHeight)
    const gap = target - messagesEl.scrollTop
    if (gap <= 0.5) {
      if (gap !== 0) { autoScrollTop = target; messagesEl.scrollTop = target }
      followActive = false
      return
    }
    const dt = followAt ? Math.min(64, Math.max(1, now - followAt)) : 16
    followAt = now
    const next = reducedMotion() ? target : Math.min(target, messagesEl.scrollTop + Math.max(1, gap * (1 - Math.pow(1 - FOLLOW_EASE, dt / 16))))
    autoScrollTop = next
    messagesEl.scrollTop = next
    if (target - messagesEl.scrollTop > 0.5) followFrame = requestAnimationFrame(followStep)
    else { if (messagesEl.scrollTop !== target) { autoScrollTop = target; messagesEl.scrollTop = target } followActive = false }
  }
  function followMessages ({ snap = false } = {}) {
    if (followFrame) cancelAnimationFrame(followFrame)
    followFrame = 0
    if (snap || reducedMotion()) {
      followActive = false
      messagesEl.scrollTop = messagesEl.scrollHeight
      return
    }
    followActive = true
    followAt = 0
    followFrame = requestAnimationFrame(followStep)
  }
  messagesEl.addEventListener('scroll', () => {
    if (autoScrollTop != null && Math.abs(messagesEl.scrollTop - autoScrollTop) < 1.5) { autoScrollTop = null; return }
    autoScrollTop = null
    if (followActive && messagesEl.scrollHeight - messagesEl.scrollTop - messagesEl.clientHeight >= 40) {
      if (followFrame) cancelAnimationFrame(followFrame)
      followFrame = 0
      followActive = false
    }
  }, { passive: true })

  // New assistant bubbles that arrive while the chat is open settle in the
  // Grok Bot way (200ms, or 180ms when they take the typing bubble's place);
  // the typing bubble they replace leaves as a ghost that lifts and fades.
  let threadShown = false
  const TYPING_EXIT_MS = 120
  function exitTyping (row) {
    if (reducedMotion() || typeof row.animate !== 'function') { row.remove(); return }
    const ghost = row.cloneNode(true)
    ghost.className = 'typing is-thinking-exit'
    ghost.removeAttribute('data-key')
    ghost.removeAttribute('role')
    ghost.setAttribute('aria-hidden', 'true')
    ghost.style.left = row.offsetLeft + 'px'
    ghost.style.top = row.offsetTop + 'px'
    ghost.style.width = row.offsetWidth + 'px'
    row.remove()
    messagesEl.append(ghost)
    setTimeout(() => ghost.remove(), TYPING_EXIT_MS + 40)
  }

  function clearRows () {
    rows.clear()
    rowsBot = null
    thread = []
    outbox = []
    statusRow = null
    replyingAfter = null
    threadShown = false
    messagesEl.textContent = ''
    toBottom = true
  }

  // "Loading…" and the like, in place of the thread.
  function showStatus (text) {
    if (rows.size) {
      for (const row of rows.values()) row.remove()
      rows.clear()
      for (const box of messagesEl.querySelectorAll('.link-previews')) box.remove()
    }
    if (!statusRow) {
      statusRow = el('li', 'messages-empty')
      messagesEl.append(statusRow)
    }
    setText(statusRow, text)
  }

  // A row's only child is its text: patch the text node itself, so a
  // streaming reply is one characterData change, not a node swap.
  function setRowText (row, text) {
    const node = row.firstChild
    if (node && node.nodeType === 3 && !node.nextSibling) {
      if (node.data !== text) node.data = text
    } else {
      row.textContent = text
    }
  }

  const setClass = (row, className) => {
    // Keep a one-shot incoming entrance class (added when the bubble arrived).
    for (const c of ['is-incoming', 'is-handoff-in']) if (row.classList.contains(c)) className += ' ' + c
    if (row.className !== className) row.className = className
  }

  function paintRow (row, item) {
    if (item.kind === 'typing') {
      if (row.className !== 'typing') {
        row.className = 'typing'
        row.setAttribute('role', 'status')
        row.textContent = ''
        for (let i = 0; i < 3; i++) row.append(document.createElement('i'))
      }
      const label = item.label || 'Typing'
      if (row.getAttribute('aria-label') !== label) row.setAttribute('aria-label', label)
      return
    }
    if (item.kind === 'steps') return paintSteps(row, item)
    if (item.kind === 'separator') {
      setClass(row, 'time-sep')
      return setRowText(row, item.text)
    }
    if (item.kind === 'status') {
      setClass(row, `delivery is-${item.state}`)
      const retry = item.state === 'failed'
      const label = row.firstChild
      if (label && label.nodeType === 3 && label.data === item.text && Boolean(row.querySelector('button')) === retry) return
      row.textContent = item.text
      if (retry) {
        const button = el('button', '', 'Retry')
        button.type = 'button'
        button.addEventListener('click', retrySend)
        row.append(button)
      }
      return
    }
    const files = Array.isArray(item.attachments) && item.attachments.length ? item.attachments : null
    // A bot's action tags (<open_chat … />) never show, even from an older
    // server (chat-directives.js; main takes them out first too).
    const stripped = item.role !== 'user' && directives ? directives.strip(item.body) : item.body
    // CMAD-133: [n] → a citation chip for the source it cited (#2303).
    const body = item.role === 'assistant' && md && md.citeLinks ? md.citeLinks(stripped, item.sources) : stripped
    const reply = item.role === 'assistant' && (item.results || (Array.isArray(item.sources) && item.sources.length)) ? { sources: item.sources, results: item.results } : null
    const actions = item.role === 'assistant' && Array.isArray(item.actions) && item.actions.length ? item.actions : null
    const memo = item.role === 'assistant' && memoApi && item.voice_memo ? item.voice_memo : null
    const ready = memo && memo.state === 'ready'
    const shape = item.role !== 'system' && !item.screenshot && !files && !actions && !memo && !reply ? format.bubbleShape(body) : null
    const rich = Boolean(item.role !== 'user' && !ready && md && md.hasMarkdown(body))
    setClass(row, ['message', `is-${item.role}`, item.groupStart && 'is-group-start', item.groupEnd && 'is-group-end', item.local && `is-${item.local}`, item.screenshot && 'has-screenshot', shape && `is-${shape}`, rich && 'is-md', files && 'has-attachments', actions && 'has-actions', ready && 'has-voice-memo'].filter(Boolean).join(' '))
    // Ready: the audio bubble in place of the words (the transcript is in
    // it, folded). Pending or failed: the words, then one line saying so.
    if (ready) {
      const sig = `memo\u0000${item.key}`
      if (bodySig.get(row) === sig) return
      bodySig.set(row, sig)
      previewText.delete(row)
      return row.replaceChildren(memoBubble(item.key, memo))
    }
    paintBody(row, body, files, rich, actions, memo, item.role === 'assistant' ? item.notice : null, reply)
    if (item.role === 'user' || item.role === 'assistant') previewText.set(row, body)
  }
  // What a bubble's link previews read (renderMessages attaches them once
  // the row is in place): its words, null for a voice memo.
  const previewText = new WeakMap()

  // A bubble's words and attachments. A reply with markdown is drawn by
  // chat-markdown.js (safe nodes only; links and Copy go through main); plain
  // text stays one text node, so a streaming reply patches in place.
  // Attachments are thumbnails (click to open) and file cards, names only.
  // Redrawn only when what it shows changes.
  const bodySig = new WeakMap()
  // A reply's notice (chat-actions.js noticeNode: the one-line sign-in, or
  // the recovery card): its actions go to main by message and action id.
  const noticeAction = (id, actionId) => (typeof api.noticeAction === 'function' ? api.noticeAction(layout.botId, id, actionId) : null)

  function paintBody (row, body, files, rich, actions = null, memo = null, notice = null, reply = null) {
    const note = notice && cardsApi && typeof notice.text === 'string' ? notice : null
    const sig = `${rich ? 1 : 0}\u0000${body}\u0000${files ? JSON.stringify(files.map((a) => [a.url, a.preview && a.preview.length, a.name])) : ''}\u0000${actions ? JSON.stringify(actions) : ''}\u0000${memo ? `${memo.state}:${memo.reason}` : ''}\u0000${note ? JSON.stringify(note) : ''}\u0000${reply ? JSON.stringify(reply) : ''}`
    if (bodySig.get(row) === sig) return
    bodySig.set(row, sig)
    if (!rich && !files && !actions && !memo && !note && !reply) return setRowText(row, body)
    const replyNodes = reply && md && md.replyCards ? md.replyCards(reply, document, mdOptions) : null
    const cards = files && att ? att.attachmentNodes(files, document, { onOpen: openAttachment }) : null
    const actionCards = actions && cardsApi ? cardsApi.actionNodes(actions, document, { onOpen: openAction }) : null
    const status = memo && memoApi ? memoApi.memoStatusNode(memo, document) : null
    const noticeRow = note ? cardsApi.noticeNode(note, document, { onAction: noticeAction }) : null
    const words = rich ? [md.render(body, document, mdOptions)] : body ? [document.createTextNode(body)] : []
    row.replaceChildren(...words, ...(replyNodes ? [replyNodes] : []), ...(status ? [status] : []), ...(cards ? [cards] : []), ...(actionCards ? [actionCards] : []), ...(noticeRow ? [noticeRow] : []))
  }

  // The working row over the typing bubble (Grok Bot's): the bot's face,
  // ONE line — what it is doing now — then the time since the row came
  // (after 10s) and the model as a tertiary caption. No bubble around it.
  // A new step re-keys the line (a fresh node, so it rises in and the old
  // one is simply gone); the same step writes nothing.
  function paintSteps (row, item) {
    const bot = botById(layout.botId)
    const sig = JSON.stringify([item.line, item.model, bot ? [bot.id, bot.avatar_color, bot.avatar_url, bot.name] : null])
    if (row.className === 'working-row' && stepsSig.get(row) === sig) return
    const fresh = row.className !== 'working-row'
    stepsSig.set(row, sig)
    if (fresh) {
      setClass(row, 'working-row')
      row.setAttribute('role', 'status')
      row.textContent = ''
      const face = el('span', 'avatar')
      face.setAttribute('aria-hidden', 'true')
      const elapsed = el('span', 'working-elapsed')
      elapsed.hidden = true
      row.append(face, el('span', 'working-line'), elapsed)
      stepsStart.set(row, Date.now())
    }
    const face = row.querySelector('.avatar')
    if (bot) paintAvatar(face, bot)
    const old = row.querySelector('.working-line')
    if (fresh || old.textContent !== item.line) {
      const lineEl = el('span', 'working-line', item.line)
      old.replaceWith(lineEl)
    }
    row.setAttribute('aria-label', item.line)
    let model = row.querySelector('.working-model')
    if (item.model) {
      if (!model) {
        model = el('span', 'working-model')
        model.setAttribute('role', 'note')
        row.append(model)
      }
      model.textContent = item.model
      model.setAttribute('aria-label', `Model: ${item.model}`)
    } else if (model) model.remove()
  }

  // The working row's clock: once a second while one is on screen.
  const stepsStart = new WeakMap() // the working row -> when it came
  let elapsedTimer = 0
  function tickElapsed () {
    const row = messagesEl.querySelector('.working-row')
    if (!row) { clearInterval(elapsedTimer); elapsedTimer = 0; return }
    const label = format.elapsedLabel(Date.now() - (stepsStart.get(row) || Date.now()))
    const node = row.querySelector('.working-elapsed')
    if (node) {
      node.hidden = !label
      if (node.textContent !== label) node.textContent = label
    }
    if (!elapsedTimer) elapsedTimer = setInterval(tickElapsed, 1000)
  }

  // The server's window of messages, joined onto what is on screen: what it
  // slid past stays, everything from its first message on is the server's.
  function mergeThread (messages) {
    const at = messages.length ? thread.findIndex((m) => m.id === messages[0].id) : -1
    thread = (at > 0 ? thread.slice(0, at).concat(messages) : messages.slice()).slice(-MAX_THREAD)
  }

  // An outbox row whose message the server now has takes that message's
  // key: the same bubble stays, it just stops being "sending".
  function adoptOutbox (messages) {
    if (!outbox.length) return
    const known = new Set(thread.map((m) => m.id))
    for (const m of messages) {
      if (m.role !== 'user' || known.has(m.id) || rows.has(m.id)) continue
      const i = outbox.findIndex((o) => !o.failed && o.body === m.body)
      if (i < 0) continue
      const row = rows.get(outbox[i].key)
      if (row) {
        rows.delete(outbox[i].key)
        rows.set(m.id, row)
        row.dataset.key = m.id
      }
      outbox.splice(i, 1)
    }
  }

  function renderMessages () {
    if (!conversation) {
      // Reopening the bot whose thread is still here: keep it on screen
      // until the fresh copy arrives, rather than flash "Loading…".
      if (rowsBot === layout.botId && rows.size) {
        if (toBottom) followMessages({ snap: true })
        return
      }
      return showStatus('Loading…')
    }
    if (rowsBot !== conversation.bot_id) {
      clearRows()
      rowsBot = conversation.bot_id
    }
    if (!conversation.history) return showStatus('Open in app to see the full conversation.')
    adoptOutbox(conversation.messages)
    mergeThread(conversation.messages)
    if (!thread.length && !outbox.length) return showStatus('No messages yet.')
    if (statusRow) {
      statusRow.remove()
      statusRow = null
    }

    const atBottom = toBottom || nearBottom()
    if (replyingAfter && !format.awaitingReply(thread, replyingAfter)) replyingAfter = null
    // The typing bubble while a reply is on its way or the bot is working
    // on an answer; "Working on …" under it.
    const typing = botById(layout.botId)?.mood === 'working'
    const items = format.threadItems(thread, { outbox, runningWork: conversation.running_work, replyingAfter, typing, working: conversation.working })
    // The reply being written, while the bot is still at work: the newest
    // message, when it is the bot's. Its link previews wait for it to end.
    const lastMessage = items.findLast((item) => item.kind === 'message')
    liveKey = (typing || conversation.working) && lastMessage && lastMessage.role === 'assistant' ? lastMessage.key : null
    const keys = new Set(items.map((item) => item.key))

    // Something kept on screen, to hold the view still if rows above it go.
    const typingWasShown = [...messagesEl.children].some((row) => row.dataset.key === 'typing')
    const anchor = atBottom ? null : [...messagesEl.children].find((row) => keys.has(row.dataset.key) && row.offsetTop + row.offsetHeight > messagesEl.scrollTop)
    const anchorTop = anchor ? anchor.offsetTop : 0

    for (const row of [...messagesEl.children]) {
      if (keys.has(row.dataset.key)) continue
      // The departing typing bubble's ghost leaves on its own timer.
      if (row.classList.contains('is-thinking-exit')) continue
      // A bubble's link previews stay with it (link-previews.js).
      if (row.dataset.previewFor && keys.has(row.dataset.previewFor)) continue
      rows.delete(row.dataset.key)
      // The reply may land a render before the typing bubble goes (the bot
      // stops "working" just after): a recent assistant arrival counts too.
      const assistantArrives = items.some((item) => item.kind === 'message' && item.role === 'assistant' && !rows.has(item.key)) ||
        [...messagesEl.querySelectorAll('.message.is-assistant.is-handoff-in, .message.is-assistant.is-incoming')].some((n) => n.getAnimations().some((a) => /^reply-(settle|handoff)-in$/.test(a.animationName)))
      if (row.dataset.key === 'typing' && threadShown && assistantArrives) exitTyping(row)
      else row.remove()
    }

    // In order; a row moves only when it is out of place.
    let cursor = messagesEl.firstChild
    for (const item of items) {
      let row = rows.get(item.key)
      let born = false
      if (!row) {
        row = el('li')
        born = true
        row.dataset.key = item.key
        if (item.kind === 'message' && !item.local) row.dataset.messageId = item.key
        rows.set(item.key, row)
      }
      if (item.kind === 'message' && !item.local && row.dataset.messageId !== item.key) row.dataset.messageId = item.key
      paintRow(row, item)
      if (born && threadShown && item.kind === 'message' && item.role === 'assistant' && !reducedMotion()) {
        row.classList.add(typingWasShown ? 'is-handoff-in' : 'is-incoming')
      }
      if (row === cursor) cursor = cursor.nextSibling
      else messagesEl.insertBefore(row, cursor)
      // Link previews right after the bubble, once it is in place: a reply
      // the bot is still writing waits.
      if (previews && item.kind === 'message') {
        previews.attach(row, previewText.get(row) || '', { settled: item.key !== liveKey, side: item.role })
        if (cursor && cursor.dataset && cursor.dataset.previewFor === item.key) cursor = cursor.nextSibling
      }
    }

    tickElapsed()
    if (atBottom) followMessages({ snap: toBottom })
    else if (anchor && anchor.offsetTop !== anchorTop) messagesEl.scrollTop += anchor.offsetTop - anchorTop
    toBottom = false
    threadShown = true
  }

  const letter = (i) => String.fromCharCode(65 + i)

  function renderInterrupted () {
    if (!interruptedEl || !window.ChatInterrupted) return
    const items = conversation && Array.isArray(conversation.interrupted) ? conversation.interrupted : []
    const key = JSON.stringify([items, resumingId])
    if (key === interruptedKey) return
    interruptedKey = key
    interruptedEl.textContent = ''
    interruptedEl.hidden = items.length === 0
    if (items.length) interruptedEl.append(window.ChatInterrupted.interruptedNodes(items, document, { onResume: resume, busyId: resumingId }))
    reportLayout()
  }

  async function resume (pieceId) {
    if (resumingId || typeof api.resume !== 'function') return
    const botId = layout.botId
    resumingId = pieceId
    renderInterrupted()
    const result = await api.resume(botId, pieceId).catch(() => null)
    resumingId = null
    if (botId !== layout.botId) return
    if (result && result.bot_id === botId) {
      conversation = result
      pendingKey = undefined
      renderMessages()
    }
    renderPending()
    showError(!result ? 'Couldn’t resume that. Try again, or open in app.' : result.resume_error || null)
  }

  function renderPending () {
    renderInterrupted()
    const pending = conversation ? conversation.pending : null
    // "Always allow" is in the key too: a poll can bring it for a card that
    // is already up.
    const key = pending ? `${pending.kind}:${pending.id}:${pending.actionable}:${pending.always_allow ? pending.always_allow_label || 1 : ''}` : null
    // Re-rendering on every poll would wipe a half-made choice.
    if (key === pendingKey) return
    pendingKey = key
    selected = new Set()
    pendingEl.textContent = ''
    pendingEl.hidden = !pending
    if (!pending) return reportLayout()

    pendingEl.append(el('div', 'pending-prompt', pending.prompt))
    if (pending.detail) pendingEl.append(el('div', 'pending-detail', pending.detail))
    const actions = el('div', 'pending-actions')

    // Waiting on something the widget can't answer itself (the manager's
    // runs, or a card without the ids): say what, and hand over to the app.
    if (!pending.actionable) {
      // CMAD-133: a form (present_form) is filled in the full chat — the seat never takes its values.
      const open = el('button', 'btn btn-primary', pending.kind === 'approval' ? 'Review in app' : pending.kind === 'form' ? 'Fill in app' : 'Answer in app')
      open.type = 'button'
      open.addEventListener('click', () => api.openInApp(layout.botId))
      actions.append(open)
      pendingEl.append(actions)
      return reportLayout()
    }

    if (pending.kind === 'approval') {
      const decline = el('button', 'btn', 'Decline')
      const approve = el('button', 'btn btn-primary', 'Approve')
      decline.type = approve.type = 'button'
      decline.addEventListener('click', () => decide('decline'))
      approve.addEventListener('click', () => decide('approve'))
      // A Manager proposal a rule may cover: save the rule and confirm.
      if (pending.always_allow) {
        const always = el('button', 'btn', pending.always_allow_label || 'Always allow')
        always.type = 'button'
        always.dataset.role = 'always-allow'
        always.title = 'Run this without asking from now on. You can revoke it in Manager settings.'
        always.addEventListener('click', () => decide('always_allow'))
        actions.append(decline, always, approve)
      } else {
        actions.append(decline, approve)
      }
      pendingEl.append(actions)
      return reportLayout()
    }

    const options = el('div', 'pending-options')
    pending.options.forEach((option, index) => {
      const button = el('button', 'option')
      button.type = 'button'
      button.dataset.optionId = option.id
      // #2299: the option's one-line subtext under its label.
      const text = el('span', 'option-text')
      text.append(el('span', 'option-label', option.label))
      if (option.detail) text.append(el('span', 'option-detail', option.detail))
      button.append(el('span', 'option-key', letter(index)), text)
      button.addEventListener('click', () => toggleOption(option.id))
      options.append(button)
    })
    pendingEl.append(options)

    let other = null
    if (pending.allow_other) {
      other = el('input', 'pending-other')
      other.type = 'text'
      other.placeholder = 'Something else…'
      other.dataset.role = 'other'
      other.addEventListener('input', updateDone)
      other.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') {
          event.preventDefault()
          submitAnswer()
        }
      })
      pendingEl.append(other)
    }

    const skip = el('button', 'btn', 'Skip')
    const done = el('button', 'btn btn-primary', 'Done')
    skip.type = done.type = 'button'
    done.dataset.role = 'done'
    skip.addEventListener('click', () => submitAnswer({ skip: true }))
    done.addEventListener('click', () => submitAnswer())
    actions.append(skip, done)
    pendingEl.append(actions)
    updateDone()
    reportLayout()
  }

  function toggleOption (id) {
    const pending = conversation?.pending
    if (!pending || pending.kind !== 'question' || !pending.actionable) return
    if (selected.has(id)) {
      selected.delete(id)
    } else {
      if (!pending.multiple) selected.clear()
      selected.add(id)
    }
    for (const button of pendingEl.querySelectorAll('.option')) {
      button.classList.toggle('is-selected', selected.has(button.dataset.optionId))
    }
    updateDone()
    // A single-choice question with no free text: one press answers it.
    if (!pending.multiple && !otherText()) submitAnswer()
  }

  const otherText = () => ($('[data-role="other"]', pendingEl)?.value || '').trim()

  function updateDone () {
    const done = $('[data-role="done"]', pendingEl)
    if (done) done.disabled = busy || (selected.size === 0 && !otherText())
  }

  // Send is live with text, or with a screenshot or files attached.
  const canSend = () => Boolean(compose.value.trim() || attached || tray.files.length)

  function setBusy (on) {
    busy = on
    sendButton.disabled = on || !canSend()
    screenButton.disabled = on || capturingHere
    for (const button of pendingEl.querySelectorAll('button')) button.disabled = on
    if (!on) updateDone()
  }

  function showError (text) {
    let line = $('.error-line', popover)
    if (!text) return line?.remove()
    if (!line) {
      line = el('div', 'error-line')
      composer.before(line)
    }
    line.textContent = text
  }

  function takeConversation (result, failure) {
    setBusy(false)
    if (!result) return showError(failure)
    showError(null)
    conversation = result
    pendingKey = undefined
    renderMessages()
    renderPending()
  }

  async function submitAnswer ({ skip = false } = {}) {
    const pending = conversation?.pending
    if (!pending || busy) return
    const text = otherText()
    if (!skip && selected.size === 0 && !text) return
    setBusy(true)
    const result = await api.answer({ bot_id: layout.botId, pending_id: pending.id, option_ids: [...selected], text, skip })
    takeConversation(result, 'Couldn’t send your answer. Try again, or open in app.')
  }

  async function decide (decision) {
    const pending = conversation?.pending
    if (!pending || busy) return
    setBusy(true)
    const result = await api.decide({ bot_id: layout.botId, pending_id: pending.id, decision })
    takeConversation(result, 'Couldn’t send that. Try again, or open in app.')
  }

  // A send shows at once, as a "Sending…" bubble (the outbox); the
  // server's reply confirms it (the same bubble, now "Delivered") or it
  // stays as "Not delivered", with Retry.
  async function deliver (entry) {
    const botId = layout.botId
    entry.failed = false
    renderMessages()
    setBusy(true)
    // `text` is what the user typed (empty for a screenshot alone); `body`
    // is the bubble's words.
    const result = await api.sendMessage(botId, entry.text ?? entry.body)
    setBusy(false)
    if (botId !== layout.botId || !outbox.includes(entry)) return
    if (result && result.screen && result.screen.status !== 'ok') takeScreenResult(result.screen)
    if (!result || result.failed) {
      entry.failed = true
      // Files the server turned away come back to the tray, with its reason.
      if (result && result.staged) setTray(result.staged)
      return renderMessages()
    }
    if (result.responded) replyingAfter = result.messages.findLast((m) => m.role === 'user')?.id || null
    takeConversation(result)
  }

  async function sendMessage () {
    const body = compose.value.trim()
    if ((!body && !attached && !tray.files.length) || busy || !layout.botId) return
    // Main attaches the held screenshot, or takes one first when the
    // message asks about the screen and the switch is on (screen-share.js),
    // and the staged files. A failed send keeps them in main for the retry.
    const screenshot = Boolean(attached)
    // The bubble shows what goes: the screenshot's and the files' thumbnails.
    const attachments = [
      ...(attached && attached.preview ? [{ kind: 'screenshot', name: 'Screenshot', preview: attached.preview }] : []),
      ...tray.files.map((f) => ({ kind: att && att.isImage(f.mime) ? 'image' : 'file', name: f.name, size: f.size, mime: f.mime, preview: f.preview })),
    ]
    const filesOnly = !body && !screenshot
    attached = null
    setTray({ files: [], refusals: [] })
    renderScreen()
    // No thread on screen to show it in (still loading, or no history
    // endpoint): send it plainly, and keep the text until it has gone.
    if (!conversation || !conversation.history) {
      setBusy(true)
      const result = await api.sendMessage(layout.botId, body)
      if (result && result.screen && result.screen.status !== 'ok') takeScreenResult(result.screen)
      if (result && !result.failed) {
        compose.value = ''
        autosize()
      }
      return takeConversation(result && !result.failed ? result : null, 'Couldn’t send your message. Try again, or open in app.')
    }
    compose.value = ''
    autosize()
    toBottom = true
    const entry = { key: `out:${++outboxSeq}`, body: body || (filesOnly ? '' : SCREENSHOT_ONLY_BODY), text: body, screenshot, failed: false, ...(attachments.length ? { attachments } : {}) }
    outbox.push(entry)
    deliver(entry)
  }

  function retrySend () {
    const entry = outbox.find((o) => o.failed)
    if (!entry || busy) return
    // Retried, it goes to the end, as a fresh send would.
    outbox.splice(outbox.indexOf(entry), 1)
    outbox.push(entry)
    toBottom = true
    deliver(entry)
  }

  // --- Share screen ----------------------------------------------------------

  function renderScreen () {
    const offered = screenState.available && Boolean(layout.botId)
    if (offered && screenButton.parentNode !== toolsSlot) toolsSlot.append(screenButton)
    if (!offered && screenButton.parentNode) screenButton.remove()
    screenButton.disabled = busy || capturingHere
    screenButton.classList.toggle('is-active', Boolean(attached))
    screenButton.setAttribute('aria-pressed', attached ? 'true' : 'false')
    const capturing = capturingHere || capturingMain
    const nodes = []
    screenEl.classList.toggle('is-capturing', capturing)
    if (capturing) {
      nodes.push(el('span', 'rec'), el('span', 'grow', 'Viewing your screen…'))
    } else if (notice) {
      nodes.push(el('span', 'grow', notice.text))
      for (const action of notice.actions || []) {
        const button = el('button', action.primary ? 'btn btn-primary' : 'btn', action.label)
        button.type = 'button'
        button.addEventListener('click', action.run)
        nodes.push(button)
      }
    } else if (attached) {
      if (attached.preview && /^data:image\/(png|jpeg);base64,/.test(attached.preview)) {
        const img = el('img')
        img.alt = 'Your screen'
        img.src = attached.preview
        nodes.push(img)
      }
      nodes.push(el('span', 'grow', 'Screenshot attached — it goes with your next message.'))
      const remove = el('button', 'btn', 'Remove')
      remove.type = 'button'
      remove.addEventListener('click', () => {
        if (layout.botId) api.discardScreen(layout.botId)
        attached = null
        renderScreen()
      })
      nodes.push(remove)
    }
    screenEl.replaceChildren(...nodes)
    screenEl.hidden = nodes.length === 0
    sendButton.disabled = busy || !canSend()
    // The placeholder types only into an empty composer with nothing attached.
    syncPlaceholder()
  }

  // --- Files: the tray, drop and paste ------------------------------------------

  function setTray (next) {
    tray = {
      files: Array.isArray(next?.files) ? next.files : [],
      refusals: Array.isArray(next?.refusals) ? next.refusals : [],
    }
    renderTray()
  }

  function renderTray () {
    if (!trayEl) return
    const nodes = att ? att.trayNodes(tray.files, tray.refusals, document, { onRemove: (id) => unstage(id) }) : []
    trayEl.replaceChildren(...nodes)
    trayEl.hidden = nodes.length === 0
    sendButton.disabled = busy || !canSend()
    syncPlaceholder()
  }

  async function unstage (id) {
    const botId = layout.botId
    if (!botId || typeof api.unstageFile !== 'function') return
    const next = await Promise.resolve(api.unstageFile(botId, id)).catch(() => null)
    if (next && botId === layout.botId) setTray(next)
  }

  // Read here (a pasted picture has no file anywhere else); main stages them
  // within the limits and answers with the tray.
  async function stageFrom (fileList) {
    const botId = layout.botId
    if (!att || !botId || typeof api.stageFiles !== 'function' || !fileList || !fileList.length) return
    if (!filesState.available) return setTray({ files: tray.files, refusals: [{ reason: 'This chat can’t take files yet.' }] })
    const limits = att.limitsFrom(filesState)
    const files = await att.readFiles(fileList, limits).catch(() => [])
    if (!files.length) return
    const next = await Promise.resolve(api.stageFiles(botId, files)).catch(() => null)
    if (next && botId === layout.botId) setTray(next)
  }

  const hasFiles = (event) => Array.from(event.dataTransfer?.types || []).includes('Files')
  let dropDepth = 0
  composer.addEventListener('dragenter', (event) => { if (!hasFiles(event)) return; event.preventDefault(); dropDepth++; composer.classList.add('is-drop-target') })
  composer.addEventListener('dragover', (event) => { if (!hasFiles(event)) return; event.preventDefault(); event.dataTransfer.dropEffect = 'copy' })
  composer.addEventListener('dragleave', () => { dropDepth = Math.max(0, dropDepth - 1); if (!dropDepth) composer.classList.remove('is-drop-target') })
  composer.addEventListener('drop', (event) => {
    if (!hasFiles(event)) return
    event.preventDefault()
    dropDepth = 0
    composer.classList.remove('is-drop-target')
    stageFrom(event.dataTransfer.files)
  })
  // A file dropped anywhere else in the window is not a navigation.
  document.addEventListener('dragover', (event) => { if (hasFiles(event)) event.preventDefault() })
  document.addEventListener('drop', (event) => { if (hasFiles(event)) event.preventDefault() })
  compose.addEventListener('paste', (event) => {
    const files = event.clipboardData?.files
    if (!files || !files.length) return
    // Pictures and files go to the tray; text on the clipboard still pastes.
    if (!event.clipboardData.getData('text/plain')) event.preventDefault()
    stageFrom(files)
  })

  function setNotice (next) {
    notice = next
    renderScreen()
  }

  function takeScreenResult (result) {
    if (!result) return setNotice({ text: 'Couldn’t capture your screen. Try again.' })
    if (result.status === 'ok') {
      attached = { preview: result.preview }
      notice = null
      renderScreen()
      compose.focus()
      return
    }
    // A refusal: the message is main's (screen-share.js MESSAGES); the
    // settings button opens a fixed pane in main, never a URL from here.
    const actions = result.settingsUrl ? [{ label: 'Open System Settings', primary: true, run: () => api.openScreenSettings() }] : []
    setNotice({ text: String(result.message || 'Couldn’t capture your screen.'), actions })
  }

  async function shareScreen () {
    if (busy || capturingHere || !layout.botId || !screenState.available) return
    if (!screenState.enabled) {
      return setNotice({
        text: 'Let Manager see your screen? It’s captured only when you ask.',
        actions: [
          { label: 'Turn on', primary: true, run: () => { api.setShareScreen(true); screenState = { ...screenState, enabled: true }; shareScreen() } },
          { label: 'Not now', run: () => setNotice(null) },
        ],
      })
    }
    notice = null
    capturingHere = true
    renderScreen()
    const botId = layout.botId
    const result = await api.shareScreen(botId, 'button').catch(() => null)
    capturingHere = false
    if (botId !== layout.botId) return renderScreen()
    takeScreenResult(result)
  }

  screenButton.addEventListener('click', () => shareScreen())

  // The field grows with its text up to --composer-max-height (the CSS
  // caps it, and scrolls past that); send is live once there is text.
  // A growing field shrinks the thread above it: one that was at the
  // bottom stays there.
  // The shared composer (composer.js) sizes the field and moves it to its
  // own row once it wraps; this keeps the thread pinned and send live.
  let stickBeforeGrow = false
  compose.addEventListener('input', () => { stickBeforeGrow = nearBottom() }, { capture: true })
  const composerField = window.CmaComposer.attach(compose, {
    onResize: () => { if (stickBeforeGrow) messagesEl.scrollTop = messagesEl.scrollHeight },
  })
  function autosize () {
    stickBeforeGrow = nearBottom()
    composerField.sync()
    sendButton.disabled = busy || !canSend()
    syncPlaceholder()
  }

  composer.addEventListener('submit', (event) => {
    event.preventDefault()
    sendMessage()
  })
  compose.addEventListener('input', () => {
    sendButton.disabled = busy || !canSend()
    syncPlaceholder()
  })
  compose.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault()
      sendMessage()
    }
  })

  picker.addEventListener('click', (event) => {
    if (event.target.closest('[data-action="collapse"]')) api.collapse()
  })

  popover.addEventListener('click', (event) => {
    const action = event.target.closest('[data-action]')?.dataset.action
    if (action === 'collapse') api.collapse()
    if (action === 'back' && typeof api.back === 'function') api.back()
    if (action === 'open-in-app' && layout.botId) api.openInApp(layout.botId)
  })

  document.addEventListener('keydown', (event) => {
    // Esc steps back one level: a chat grown out of the card goes back to
    // the card; anything else closes.
    if (event.key === 'Escape') {
      event.preventDefault()
      if (layout.expanded && layout.mode === 'thread' && typeof api.back === 'function') api.back()
      else api.collapse()
      return
    }
    // A–H pick a question's options, unless the user is typing.
    const typing = /^(INPUT|TEXTAREA)$/.test(document.activeElement?.tagName || '')
    const pending = conversation?.pending
    if (typing || !pending || pending.kind !== 'question' || !pending.actionable || event.metaKey || event.ctrlKey || event.altKey) return
    const index = event.key.length === 1 ? event.key.toUpperCase().charCodeAt(0) - 65 : -1
    if (index >= 0 && index < pending.options.length) {
      event.preventDefault()
      toggleOption(pending.options[index].id)
    }
  })

  // --- From main -----------------------------------------------------------

  api.onState((next) => {
    if (!next || !Array.isArray(next.bots)) return
    view = next
    if (next.files && typeof next.files === 'object') {
      filesState = { available: next.files.available === true, max_files: next.files.max_files, max_file_bytes: next.files.max_file_bytes }
    }
    if (next.screen_share && typeof next.screen_share === 'object') {
      screenState = { available: next.screen_share.available === true, enabled: next.screen_share.enabled === true }
      renderScreen()
    }
    renderWorkspace()
    renderDock()
    if (layout.expanded && isChat(layout.mode)) {
      renderHead()
      renderMessages() // the typing dots follow the bot's mood
    }
    if (layout.expanded && layout.mode === 'picker') renderPicker()
    if (card) renderRecentsHead()
    autoHideOnState()
  })

  // A bot's answer arrived (main, arrivals.js): its seat nudges, and — with
  // "Show finished work" on — a pill drips out beside the dock.
  if (typeof api.onArrival === 'function') {
    api.onArrival((arrival) => {
      if (!arrival || typeof arrival.bot_id !== 'string') return
      nudgeSeat(arrival.bot_id)
      if (arrival.shelf) shelfArrive(arrival)
    })
  }

  api.onLayout((next) => {
    if (!next) return
    const opened = next.expanded && isChat(next.mode) && (next.botId !== layout.botId || !isChat(layout.mode) || next.threadId !== layout.threadId)
    const pickerOpened = next.expanded && next.mode === 'picker' && !(layout.expanded && layout.mode === 'picker')
    layout = next
    if (next.expanded && next.mode === 'thread') lastThreadId = next.threadId || null
    document.documentElement.dataset.side = next.side === 'left' ? 'left' : 'right'
    document.documentElement.toggleAttribute('data-no-drag', next.draggable === false)
    document.documentElement.toggleAttribute('data-expanded', Boolean(next.expanded))
    dock.style.top = `${next.dockTop + SHADOW_TOP}px`
    shelfEl.style.top = `${next.dockTop + SHADOW_TOP + SHELF_INSET}px`
    if (next.tuck) tuck()
    if (next.budIn) budIn(next.side)
    autoHideCheck()
    if (tucked) placeStrip()
    const wantChat = next.expanded && isChat(next.mode)
    const wantPicker = next.expanded && next.mode === 'picker'
    // The card growing into the chat (a row opened), the chat shrinking back
    // into the card, the chat closing into the seat.
    const morphing = Boolean(next.expanded && next.mode === 'thread' && next.opening && card && !recentsEl.hidden && !cardClosing && card.botId === next.botId && !morph)
    const stepping = Boolean(next.expanded && next.mode === 'recents' && next.back === true)
    const closingThread = Boolean(next.closing && next.closingMode === 'thread')
    popover.classList.toggle('is-thread', Boolean((next.expanded && next.mode === 'thread') || stepping || closingThread))
    for (const [panel, want] of [[popover, wantChat], [picker, wantPicker]]) {
      if (panel === popover && (stepping || closingThread)) continue
      if (want) {
        delete panel.dataset.closing
        if (panel.hidden && next.opening && !(panel === popover && (morphing || morph))) armPanel(panel)
        panel.hidden = false
      } else if (next.closing && !panel.hidden) {
        closePanel(panel)
      } else if (!('closing' in panel.dataset)) {
        panel.hidden = true
      }
    }
    if (stepping && Number.isFinite(next.cardTop)) backToCard(next)
    else if (next.expanded && next.mode === 'recents' && Number.isFinite(next.cardTop) && Number.isFinite(next.cardHeight)) showCard(next)
    else if (next.closing && next.closingMode === 'recents') closeCard()
    else if (morphing) placeCard(next)
    else if (!cardClosing && !morph) hideCard()
    for (const panel of [popover, picker]) {
      if (panel.hidden || 'closing' in panel.dataset) continue
      panel.style.top = `${next.popoverTop}px`
      panel.style.height = `${next.popoverHeight}px`
      // The composer's field caps at 40% of the panel (the web's 40% of the
      // viewport; this window is taller than the panel).
      panel.style.setProperty('--composer-field-max', `${Math.round(next.popoverHeight * 0.4)}px`)
    }
    if (pickerOpened) {
      pickerQuery.value = ''
      renderPicker()
      pickerQuery.focus()
    }
    if (opened) {
      conversation = null
      pendingKey = undefined
      if (rowsBot !== next.botId) clearRows()
      toBottom = true
      showError(null)
      // Main drops a held screenshot and the staged files when the chat closes.
      attached = null
      notice = null
      setTray({ files: [], refusals: [] })
      renderScreen()
      renderHead()
      renderMessages()
      renderPending()
      compose.focus()
    }
    if (morphing) morphIn(next)
    if (closingThread) closeThread(next)
    if (!next.expanded || !isChat(next.mode)) {
      conversation = null
      pendingKey = undefined
      replyingAfter = null
    }
    syncPlaceholder()
    reportLayout()
  })

  api.onConversation((next) => {
    if (!next || next.bot_id !== layout.botId) return
    conversation = next
    renderMessages()
    renderPending()
  })

  // The indicator from main: up for the whole capture (and a moment after),
  // the same as the island's chip.
  if (typeof api.onScreen === 'function') {
    api.onScreen((payload) => {
      capturingMain = Boolean(payload && payload.capturing)
      renderScreen()
    })
  }

  api.ready()
})()
