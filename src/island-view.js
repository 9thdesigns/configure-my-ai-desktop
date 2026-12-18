// The island window's page (src/island.html): the status pill and its
// question card. Renders only what main sends over window.cmaIsland
// (src/island-preload.js), every string as text; every action is a request
// to main.

(() => {
  'use strict'

  const api = window.cmaIsland
  if (!api) return
  // Paused while locked, asleep, hidden or covered; solid under reduced
  // transparency (ambient-view.js).
  if (window.Ambient) window.Ambient.attach(document, api.onAmbient)

  const $ = (sel) => document.querySelector(sel)
  const island = $('#island')
  const bar = $('[data-role="bar"]')
  const avatar = $('[data-role="avatar"]')
  const nameEl = $('[data-role="name"]')
  const chipEl = $('[data-role="chip"]')
  const card = $('[data-role="card"]')
  const promptEl = $('[data-role="prompt"]')
  const optionsEl = $('[data-role="options"]')
  const other = $('[data-role="other"]')
  const actionsEl = $('[data-role="actions"]')
  const errorEl = $('[data-role="error"]')

  let view = null
  const MODES = ['idle', 'working', 'message', 'question', 'approval', 'recording']
  let layout = { expanded: false, focused: false }
  let cardKey
  let selected = new Set()
  let busy = false

  const el = (tag, className, text) => {
    const node = document.createElement(tag)
    if (className) node.className = className
    if (text !== undefined) node.textContent = text
    return node
  }

  // The bot's avatar — the web app's animated CFA face, its picture, or its
  // initials (src/avatar-render.js decides, and swaps states in place).
  const avatars = window.CfaAvatar
  const paintAvatar = (bot) => avatars.paint(avatar, bot)
  avatars.watch(window, document)
  if (typeof api.onAvatarCss === 'function') api.onAvatarCss((payload) => avatars.applyCss(document, payload && payload.css))

  function reportHeight () {
    requestAnimationFrame(() => {
      // Open, the window is sized for where the shell is going (its
      // content's full height), not each frame of the spring.
      const clipEl = island.querySelector('.island-clip')
      const menuEl = document.querySelector('[data-role="menu"]')
      let natural = shellOpen && clipEl ? Math.max(island.offsetHeight, clipEl.scrollHeight) : island.offsetHeight
      // An open menu (the actions menu, or the "/" menu opening downward)
      // hangs below the island's content: room for it.
      if (menuEl) for (const m of document.querySelectorAll('.menu:not([hidden]):not([inert])')) natural = Math.max(natural, m.offsetTop + m.offsetHeight + 8)
      api.reportHeight(Math.ceil(natural))
      reportHitRects()
    })
  }
  if (typeof ResizeObserver === 'function') new ResizeObserver(reportHeight).observe(island)

  // Where the window takes the mouse: the pill (and its card) and its
  // shoulders, a few px over; everywhere else in the window clicks through
  // to whatever is underneath.
  const SLACK = 8
  function reportHitRects () {
    if (typeof api.reportHitRects !== 'function') return
    const r = island.getBoundingClientRect()
    const rects = [{ x: r.left - SLACK, y: r.top - SLACK, width: r.width + SLACK * 2, height: r.height + SLACK * 2 }]
    // A menu on its way out (inert) is already gone from the hit area.
    for (const m of document.querySelectorAll('.menu:not([hidden]):not([inert])')) {
      const b = m.getBoundingClientRect()
      rects.push({ x: b.left - SLACK, y: b.top - SLACK, width: b.width + SLACK * 2, height: b.height + SLACK * 2 })
    }
    api.reportHitRects(rects)
  }
  island.addEventListener('transitionend', reportHitRects)

  const letter = (i) => String.fromCharCode(65 + i)

  // 16px line icons, drawn here (no assets): name → path data.
  const ICONS = {
    camera: 'M2.5 5.5h2.2l1.1-1.7h4.4l1.1 1.7h2.2v7h-11z M8 11a2.2 2.2 0 1 0 0-4.4 2.2 2.2 0 0 0 0 4.4z',
    display: 'M2 3.5h12v8H2z M6 14h4 M8 11.5V14',
    window: 'M2 3h12v10H2z M2 6h12',
    crop: 'M4.5 1.5v10h10 M1.5 4.5h10v10',
    record: 'M8 13.5a5.5 5.5 0 1 0 0-11 5.5 5.5 0 0 0 0 11z M8 10a2 2 0 1 0 0-4 2 2 0 0 0 0 4z',
    share: 'M8 2v8 M4.75 5.25 8 2l3.25 3.25 M3 9.5v4h10v-4',
    clip: 'M10.5 4.5 5.6 9.4a1.4 1.4 0 0 0 2 2l5-5a2.8 2.8 0 0 0-4-4l-5 5a4.2 4.2 0 0 0 6 6l4.4-4.4',
    mic: 'M6 3.25a2 2 0 0 1 4 0V8a2 2 0 0 1-4 0z M3.5 7.5a4.5 4.5 0 0 0 9 0 M8 12v2.25',
    open: 'M9 2.5h4.5V7 M13.5 2.5 7.5 8.5 M11.5 9.5v4h-9v-9h4',
    close: 'M4.5 4.5l7 7 M11.5 4.5l-7 7',
  }
  const SVG = 'http://www.w3.org/2000/svg'
  function icon (name, className = 'menu-icon') {
    const svg = document.createElementNS(SVG, 'svg')
    svg.setAttribute('viewBox', '0 0 16 16')
    svg.setAttribute('width', '16')
    svg.setAttribute('height', '16')
    svg.setAttribute('class', className)
    svg.setAttribute('aria-hidden', 'true')
    const p = document.createElementNS(SVG, 'path')
    p.setAttribute('d', ICONS[name] || '')
    p.setAttribute('fill', 'none')
    p.setAttribute('stroke', 'currentColor')
    p.setAttribute('stroke-width', '1.4')
    p.setAttribute('stroke-linecap', 'round')
    p.setAttribute('stroke-linejoin', 'round')
    svg.append(p)
    return svg
  }

  // mm:ss (h:mm:ss past an hour): recorder.js clock().
  function clockText (ms) {
    const total = Math.max(0, Math.floor((Number(ms) || 0) / 1000))
    const h = Math.floor(total / 3600)
    const m = Math.floor((total % 3600) / 60)
    const sec = total % 60
    const two = (n) => String(n).padStart(2, '0')
    return h ? `${h}:${two(m)}:${two(sec)}` : `${two(m)}:${two(sec)}`
  }

  // The chip: the state's label, or while recording the label and a timer
  // that counts on from what main said (a fake clock in the tests).
  let recTimer = 0
  function renderChip (v) {
    clearInterval(recTimer)
    recTimer = 0
    if (!v.recording) {
      chipEl.textContent = v.chip.label
      return
    }
    const base = performance.now() - (Number(v.recording.elapsedMs) || 0)
    const label = el('span', 'chip-label', v.chip.label)
    const time = el('span', 'chip-timer', clockText(performance.now() - base))
    time.setAttribute('role', 'timer')
    chipEl.replaceChildren(label, time)
    recTimer = setInterval(() => { time.textContent = clockText(performance.now() - base) }, 250)
  }
  const otherText = () => other.value.trim()

  function setError (text) {
    errorEl.hidden = !text
    errorEl.textContent = text || ''
  }

  function button (label, className, onClick) {
    const node = el('button', className, label)
    node.type = 'button'
    node.addEventListener('click', onClick)
    return node
  }

  // The card for what the bot is waiting on — or, when it isn't waiting, the
  // detail line and a way into the app.
  function renderCard () {
    const pending = view?.pending
    // "Always allow" is in the key: the island learns of it after the card
    // is up (from the Manager's conversation, island-window.js
    // withAlwaysAllow), and the card must be drawn again when it does.
    const key = pending ? `${view.bot.id}:${pending.kind}:${pending.id}:${pending.actionable}:${pending.always_allow ? pending.always_allow_label || 1 : ''}` : `${view?.bot.id}:none:${view?.detail}`
    if (key === cardKey) return
    cardKey = key
    selected = new Set()
    optionsEl.textContent = ''
    actionsEl.textContent = ''
    other.value = ''
    other.hidden = true
    setError(null)
    if (!view) return

    const openButton = button('Open in app', 'btn-link', () => api.openInApp(view.bot.id))

    if (!pending) {
      promptEl.textContent = view.detail || view.chip.label
      actionsEl.append(button('Open', 'btn btn-primary', () => api.openInApp(view.bot.id)))
      return reportHeight()
    }

    promptEl.textContent = pending.prompt

    if (!pending.actionable) {
      actionsEl.append(button(pending.kind === 'approval' ? 'Review in app' : 'Answer in app', 'btn btn-primary', () => api.openInApp(view.bot.id)))
      return reportHeight()
    }

    if (pending.kind === 'approval') {
      const buttons = [openButton, button('Decline', 'btn', () => decide('decline'))]
      // A Manager proposal a rule may cover: save the rule and confirm.
      if (pending.always_allow) {
        const always = button(pending.always_allow_label || 'Always allow', 'btn', () => decide('always_allow'))
        always.dataset.role = 'always-allow'
        always.title = 'Run this without asking from now on. You can revoke it in Manager settings.'
        buttons.push(always)
      }
      actionsEl.append(...buttons, button('Approve', 'btn btn-primary', () => decide('approve')))
      return reportHeight()
    }

    pending.options.slice(0, 26).forEach((option, index) => {
      const node = el('button', 'option')
      node.type = 'button'
      node.dataset.optionId = option.id
      node.append(el('span', 'option-key', letter(index)), el('span', '', option.label))
      node.addEventListener('click', () => toggle(option.id))
      optionsEl.append(node)
    })
    other.hidden = !pending.allow_other
    const done = button('Done', 'btn btn-primary', () => submit())
    done.dataset.role = 'done'
    actionsEl.append(openButton, button('Skip', 'btn', () => submit({ skip: true })), done)
    updateDone()
    reportHeight()
  }

  function updateDone () {
    const done = actionsEl.querySelector('[data-role="done"]')
    if (done) done.disabled = busy || (selected.size === 0 && !otherText())
  }

  function toggle (id) {
    const pending = view?.pending
    if (!pending || pending.kind !== 'question' || busy) return
    if (selected.has(id)) {
      selected.delete(id)
    } else {
      if (!pending.multiple) selected.clear()
      selected.add(id)
    }
    for (const node of optionsEl.querySelectorAll('.option')) node.classList.toggle('is-selected', selected.has(node.dataset.optionId))
    updateDone()
    if (!pending.multiple && !otherText()) submit()
  }

  function setBusy (on) {
    busy = on
    for (const node of card.querySelectorAll('button')) node.disabled = on
    other.disabled = on
    if (!on) updateDone()
  }

  async function submit ({ skip = false } = {}) {
    const pending = view?.pending
    if (!pending || busy) return
    const text = otherText()
    if (!skip && selected.size === 0 && !text) return
    setBusy(true)
    const ok = await api.answer({ bot_id: view.bot.id, pending_id: pending.id, option_ids: [...selected], text, skip })
    setBusy(false)
    setError(ok ? null : 'Couldn’t send that. Try again, or open in app.')
  }

  async function decide (decision) {
    const pending = view?.pending
    if (!pending || busy) return
    setBusy(true)
    const ok = await api.decide({ bot_id: view.bot.id, pending_id: pending.id, decision })
    setBusy(false)
    setError(ok ? null : 'Couldn’t send that. Try again, or open in app.')
  }

  other.addEventListener('input', updateDone)
  other.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault()
      submit()
    }
  })

  // Hover opens the card without focus; a click takes focus (for the
  // shortcuts and "Something else").
  island.addEventListener('mouseenter', () => {
    island.classList.add('is-hover')
    hovering = true
    refresh()
    api.hover(true)
  })
  // Haptics (main's haptics.js): a tick on reaching the grabber — a zone a
  // little bigger than it, since it doesn't take the pointer itself.
  let onGrabber = false
  island.addEventListener('pointermove', (event) => {
    if (typeof api.haptic !== 'function') return
    const g = grabber.getBoundingClientRect()
    const near = Number(grabber.style.opacity || 0) > 0.5 && event.clientX >= g.left - 8 && event.clientX <= g.right + 8 && event.clientY >= g.top - 6 && event.clientY <= g.bottom + 6
    if (near === onGrabber) return
    onGrabber = near
    api.haptic(near ? 'hover' : 'leave', 'grabber')
  })
  island.addEventListener('mouseleave', () => {
    if (onGrabber && typeof api.haptic === 'function') api.haptic('leave', 'grabber')
    onGrabber = false
    island.classList.remove('is-hover')
    hovering = false
    refresh()
    api.hover(false)
  })
  // A click on the bar opens the Manager composer (whatever the state);
  // a second click closes it again. While recording, it stops.
  bar.addEventListener('click', () => {
    if (view?.recording && typeof api.stopRecording === 'function') return api.stopRecording()
    if (layout.composing || (layout.expanded && layout.focused)) return closeOpen()
    api.compose()
  })
  card.addEventListener('mousedown', () => { if (!layout.focused) api.activate() })

  // Drag the pill by its bar or the grabber: main slides it along the edge
  // (or flips it to the other one) and the centre magnet catches it. A tap
  // stays a click (drag-gesture.js); the card, with its text and options,
  // never drags.
  if (window.DragGesture && typeof api.drag === 'function') {
    window.DragGesture.attach(island, (phase, x, y) => api.drag(phase, x, y), {
      onDragChange: (on) => {
        document.documentElement.toggleAttribute('data-dragging', on)
        dragging = on
        refresh()
      },
    })
  }

  // The keyboard's way to move it, with the bar focused: Alt + left / right
  // along the edge, Alt + up / down to the top or bottom edge.
  bar.addEventListener('keydown', (event) => {
    if (!event.altKey || event.metaKey || event.ctrlKey || typeof api.move !== 'function') return
    const input = { ArrowLeft: { step: -1 }, ArrowRight: { step: 1 }, ArrowUp: { edge: 'top' }, ArrowDown: { edge: 'bottom' } }[event.key]
    if (!input) return
    event.preventDefault()
    event.stopPropagation()
    api.move(input)
  })

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      event.preventDefault()
      closeOpen()
      return
    }
    const pending = view?.pending
    if (layout.composing || document.activeElement === other || !pending || !pending.actionable || event.metaKey || event.ctrlKey || event.altKey) return
    if (pending.kind === 'question') {
      const index = event.key.length === 1 ? event.key.toUpperCase().charCodeAt(0) - 65 : -1
      if (index >= 0 && index < Math.min(pending.options.length, 4)) {
        event.preventDefault()
        toggle(pending.options[index].id)
      }
      if (event.key === 'Enter') submit()
    }
  })

  let shownMode = null
  api.onView((next) => {
    if (!next || !next.bot || !next.chip) return
    const mode = MODES.includes(next.mode) ? next.mode : 'idle'
    // A new state (or a new bot in the same state): swap the content.
    if (shownMode !== null && (mode !== shownMode || next.bot.id !== view?.bot.id || next.chip.label !== view?.chip.label)) startSwap()
    shownMode = mode
    view = next
    island.dataset.mode = mode
    island.dataset.chip = next.chip.kind
    island.classList.toggle('is-idle', next.idle === true)
    paintAvatar(next.bot)
    nameEl.textContent = next.bot.name
    renderChip(next)
    // What a screen reader says: the bot, its state, and the badge's count
    // (the badge itself is hidden from it): "Ops: Questions, 2 need you".
    const needs = Math.max(0, Math.trunc(Number(next.badge)) || 0)
    bar.setAttribute('aria-label', `${next.bot.name}: ${next.chip.label}${needs ? `, ${needs} ${needs === 1 ? 'needs' : 'need'} you` : ''}`)
    renderBadge(next)
    renderStack(next)
    renderCard()
  })

  // The pill's place in the window (island-placement.js): its centre, its
  // compact size, the edge it hangs from, and the notch it wraps. The window
  // never moves while the pill animates: width, the hover growth, the
  // magnet's settle and the grabber are springs on animation frames
  // (motion.js), so a reduced-motion setting makes each one jump.
  const root = document.documentElement
  const grabber = $('[data-role="grabber"]')
  const Motion = window.Motion
  const reducedMotion = () => root.dataset.motion === 'reduce' || Boolean(Motion && Motion.prefersReducedMotion(window))
  const SPRING = {
    shape: { response: 0.42, dampingFraction: 1 }, // the width, opening and closing
    hover: { response: 0.42, dampingFraction: 0.7 }, // the hover growth, the magnet, the grabber widening
    fade: { response: 0.24, dampingFraction: 1 }, // the grabber fading in (most of the way in ~120ms)
  }
  const OPEN_WIDTH = 420 // the card (a preview, a question, an approval): OpenBot's expanded width
  const HOVER_GROW = 8 // taller, away from the edge (room for the grabber)
  const HOVER_WIDEN = 32 // and wider
  const GRABBER = { width: 28, dragging: 36 }
  // Hovered, the avatar grows to 1.2x and moves 10px out (toward the pill's
  // end) and 4px away from the edge.
  const AVATAR_LIFT = { scale: 0.2, out: 10, down: 4 }

  // A value that springs to its targets and paints itself; without
  // motion.js (it always ships with the page) it just jumps.
  function live (value, spring, paint, onRest = () => {}) {
    paint(value)
    if (!Motion) return { setTarget: (v) => { paint(v); onRest(v) }, jump: (v) => { paint(v); onRest(v) }, setSpring () {}, stop () {}, value }
    return Motion.createSpring({ value, spring, onUpdate: paint, onRest, reduced: reducedMotion })
  }
  // Whole pixels, so the face stays on the pixel grid mid-spring.
  const px = (v) => `${Math.round(v)}px`
  const widthSpring = live(212, SPRING.shape, (v) => island.style.setProperty('--w', px(Math.max(0, v))), reportHitRects)
  const growSpring = live(0, SPRING.hover, (v) => island.style.setProperty('--grow', px(Math.max(0, v))), reportHitRects)
  const nudgeSpring = live(0, SPRING.hover, (v) => island.style.setProperty('--nudge', px(v)))
  const grabOpacity = live(0, SPRING.fade, (v) => { grabber.style.opacity = String(Math.min(Math.max(v, 0), 1)) })
  const grabWidth = live(GRABBER.width, SPRING.hover, (v) => { grabber.style.width = `${v}px` })
  const avatarWrap = $('[data-role="avatar-wrap"]')
  const avatarLift = live(0, SPRING.hover, (v) => {
    // No transform at rest: a transformed box puts the face off the pixel grid.
    if (Math.abs(v) < 0.001) { avatarWrap.style.transform = ''; return }
    const away = island.dataset.edge === 'bottom' ? -1 : 1
    avatarWrap.style.transform = `translate(${(-AVATAR_LIFT.out * v).toFixed(2)}px, ${(away * AVATAR_LIFT.down * v).toFixed(2)}px) scale(${(1 + AVATAR_LIFT.scale * v).toFixed(4)})`
  })

  let hovering = false
  let dragging = false
  let pillWidth = 212
  // The active row widens the compact pill by its own width, so the lead's
  // name keeps its room (not in a notch wrap: the wings already have it).
  let stackWiden = 0
  let placed = false
  const focusShown = () => bar.matches(':focus-visible')

  // Where every spring is heading, from what is going on now.
  function refresh () {
    const open = shellOpen
    const lifted = (hovering || dragging) && !open
    widthSpring.setTarget(open ? (openSection === compose ? COMPOSE_WIDTH : OPEN_WIDTH) : pillWidth + stackWiden + (lifted ? HOVER_WIDEN : 0))
    growSpring.setTarget(lifted ? HOVER_GROW : 0)
    avatarLift.setTarget(lifted ? 1 : 0)
    grabOpacity.setTarget((hovering || dragging || focusShown()) && !open && layout.draggable !== false ? 1 : 0)
    grabWidth.setTarget(dragging ? GRABBER.dragging : GRABBER.width)
  }
  // Keyboard focus shows the grabber too (it is what says "this moves"):
  // checked on focus, and on the first key after a mouse focus.
  bar.addEventListener('focus', refresh)
  bar.addEventListener('blur', refresh)
  bar.addEventListener('keyup', refresh)

  let lastPill = null
  let lastSnapped = false
  function applyPill (pill, snapped) {
    if (!pill || typeof pill !== 'object') return
    const num = (n, lo, hi) => Math.min(Math.max(Number(n) || 0, lo), hi)
    const style = island.style
    style.setProperty('--cx', `${num(pill.centre, 0, 4000)}px`)
    style.setProperty('--pill-h', `${num(pill.height, 20, 60)}px`)
    style.setProperty('--notch-w', `${pill.wrap ? num(pill.notchWidth, 0, 400) : 0}px`)
    pillWidth = num(pill.width, 100, 600)
    const edge = pill.edge === 'bottom' ? 'bottom' : 'top'
    const flipped = lastPill && lastPill.edge !== edge
    island.dataset.edge = edge
    island.toggleAttribute('data-wrap', pill.wrap === true)
    // The magnet caught it, or let it go: main moved the window, so draw
    // the pill where the pointer had it and spring the rest of the way.
    if (lastPill && snapped !== lastSnapped && !flipped) {
      nudgeSpring.jump(num(lastPill.screenX, -1e5, 1e5) - num(pill.screenX, -1e5, 1e5) + nudgeSpring.value)
      nudgeSpring.setTarget(0)
    }
    // To the other edge: it fades up where it lands.
    if (flipped && Motion) Motion.animateSpring(island, SPRING.shape, { property: 'opacity', from: 0.4, to: 1, reduced: reducedMotion() })
    lastPill = pill
    lastSnapped = snapped
  }

  // --- The mode swap: a change of state (idle → working → a message …)
  // takes the old content out over SWAP_OUT_MS — fading, shrinking to
  // 0.985 and blurring 4px — while the width springs to its new size, then
  // springs the new content in from 0.965 with the blur clearing. Frames
  // run on requestAnimationFrame (a fake clock in the tests); with reduced
  // motion the content simply changes.
  const content = $('[data-role="content"]')
  const SWAP_OUT_MS = 160
  const SWAP_OUT = { scale: 0.985, blur: 4 }
  const SWAP_IN = { from: 0.965, blur: 4, spring: { response: 0.42, dampingFraction: 1 } }
  let ghost = null
  let swapFrame = 0
  let swapIn = null

  const look = (el, { opacity, scale, blur }) => {
    el.style.opacity = opacity >= 0.999 ? '' : String(Math.max(0, opacity))
    el.style.transform = scale === 1 ? '' : `scale(${scale.toFixed(4)})`
    el.style.filter = blur < 0.05 ? '' : `blur(${blur.toFixed(2)}px)`
  }

  function endSwap () {
    if (swapFrame) cancelAnimationFrame(swapFrame)
    swapFrame = 0
    if (swapIn) swapIn.stop()
    swapIn = null
    if (ghost) ghost.remove()
    ghost = null
    look(content, { opacity: 1, scale: 1, blur: 0 })
  }

  // Call before the new content is painted into the bar.
  function startSwap () {
    endSwap()
    if (reducedMotion() || !Motion) return
    ghost = content.cloneNode(true)
    ghost.classList.add('bar-ghost')
    ghost.removeAttribute('data-role')
    ghost.setAttribute('aria-hidden', 'true')
    for (const n of ghost.querySelectorAll('[data-role]')) n.removeAttribute('data-role')
    Object.assign(ghost.style, { left: `${content.offsetLeft}px`, top: `${content.offsetTop}px`, width: `${content.offsetWidth}px`, height: `${content.offsetHeight}px` })
    bar.append(ghost)
    look(content, { opacity: 0, scale: SWAP_IN.from, blur: SWAP_IN.blur })
    const t0 = performance.now()
    const out = () => {
      const t = Math.min(1, (performance.now() - t0) / SWAP_OUT_MS)
      if (ghost) look(ghost, { opacity: 1 - t, scale: 1 - (1 - SWAP_OUT.scale) * t, blur: SWAP_OUT.blur * t })
      if (t < 1) { swapFrame = requestAnimationFrame(out); return }
      swapFrame = 0
      if (ghost) ghost.remove()
      ghost = null
      swapIn = Motion.createSpring({
        value: 0,
        spring: SWAP_IN.spring,
        reduced: reducedMotion,
        onUpdate: (p) => look(content, { opacity: Math.min(1, p), scale: SWAP_IN.from + (1 - SWAP_IN.from) * p, blur: SWAP_IN.blur * Math.max(0, 1 - p) }),
        onRest: () => { swapIn = null; look(content, { opacity: 1, scale: 1, blur: 0 }) },
      })
      swapIn.setTarget(1)
    }
    swapFrame = requestAnimationFrame(out)
  }

  // The avatar's badge: DX2's jelly badge (window.CmaJellyBadge, once the
  // dock ships it) paints the count; without it the island shows none, as
  // before.
  const badgeSlot = $('[data-role="badge"]')
  function renderBadge (v) {
    const jelly = window.CmaJellyBadge
    const count = Math.max(0, Math.trunc(Number(v && v.badge)) || 0)
    if (!jelly || typeof jelly.paint !== 'function') { badgeSlot.hidden = true; return }
    // The slot stays; paint decides — it plays the badge out (and empties
    // itself after), and shows the working dots, which come with count 0.
    badgeSlot.hidden = false
    // A dot, no digits (the count is in the chip and the label): green for
    // something new, red for a failure (its island mode is "message") or
    // anything waiting on the user (island.css).
    jelly.paint(badgeSlot, { count, mode: v.chip && v.chip.kind === 'failed' ? 'failed' : v.mode, dot: true })
  }

  // The active row (island-active.js): the dock's other active faces
  // tucked behind the lead, most recent first, each with the dock's own
  // badge (CmaJellyBadge.forBot: the count, "?", "!" or the working dots),
  // and "+N" for the rest. Faces are kept by bot id, so a face that stays
  // keeps its badge (and its roll) and a new one buds in.
  const stackEl = $('[data-role="stack"]')
  const stackFaces = new Map()
  function renderStack (v) {
    const faces = (v && v.stack && Array.isArray(v.stack.faces)) ? v.stack.faces.filter((f) => f && f.id) : []
    const more = Math.max(0, Math.trunc(Number(v && v.stack && v.stack.more)) || 0)
    const ids = faces.map((f) => String(f.id))
    for (const [id, node] of stackFaces) if (!ids.includes(id)) { node.remove(); stackFaces.delete(id) }
    faces.forEach((f, i) => {
      const id = String(f.id)
      let node = stackFaces.get(id)
      if (!node) {
        node = el('span', 'stack-face')
        node.dataset.botId = id
        node.append(el('span', 'avatar'), el('span', 'stack-badge'))
        stackFaces.set(id, node)
      }
      if (stackEl.children[i] !== node) stackEl.insertBefore(node, stackEl.children[i] || null)
      avatars.paint(node.firstChild, f)
      node.dataset.working = f.working ? 'true' : 'false'
      node.dataset.open = f.open ? 'true' : 'false'
      const jelly = window.CmaJellyBadge
      if (jelly && typeof jelly.paint === 'function') jelly.paint(node.lastChild, { ...jelly.forBot(f), dot: true })
    })
    let moreEl = stackEl.querySelector(':scope > .stack-more')
    if (more > 0) {
      if (!moreEl) moreEl = el('span', 'stack-more')
      moreEl.textContent = `+${more}`
      stackEl.append(moreEl)
    } else if (moreEl) moreEl.remove()
    stackEl.hidden = faces.length === 0 && more === 0
    island.toggleAttribute('data-stacked', !stackEl.hidden)
    const widen = stackEl.hidden || island.hasAttribute('data-wrap') ? 0 : stackEl.offsetWidth + 2
    if (widen !== stackWiden) { stackWiden = widen; refresh() }
    // A screen reader hears who else is active ("Ops: Working…, and Ada, Lin active").
    if (!stackEl.hidden && v && v.bot) {
      const names = faces.map((f) => f.name).filter(Boolean)
      const tail = names.length ? `, and ${names.join(', ')}${more ? ` and ${more} more` : ''} active` : ''
      bar.setAttribute('aria-label', `${bar.getAttribute('aria-label') || ''}${tail}`)
    }
  }

  // --- Opening and closing -------------------------------------------------
  // Open: the shell springs out (open .42/1) to the card (420) or the
  // composer (440) — width, height, corners 16→24, shoulders 6→18 — and
  // 90ms later its rows come in one after another (0/40/80ms, .34/.88),
  // blur clearing. Closing (Esc, a click away): the rows go first (280ms),
  // then the shell (close .45/1), about 540ms in all; main keeps the window
  // open-sized until then. Reduced motion: 150ms opacity fades, no springs.
  const clip = $('.island-clip')
  const compose = $('[data-role="compose"]')
  const COMPOSE_WIDTH = 440
  const SPRING_OPEN = { response: 0.42, dampingFraction: 1 }
  const SPRING_CLOSE = { response: 0.45, dampingFraction: 1 }
  const SPRING_CONTENT = { response: 0.34, dampingFraction: 0.88 }
  const CONTENT_DELAY_MS = 90
  const ROW_STAGGER_MS = 40
  const CONTENT_EXIT_MS = 280
  const FADE_MS = 150
  const CORNER = { open: 24 }
  const SHOULDER = { compact: 6, open: 18 }
  let shellOpen = false
  let openSection = null
  let contentOut = false
  let exiting = null
  let heightRun = null
  let rowTimers = []
  let rowSprings = []

  const openness = live(0, SPRING_OPEN, (p) => {
    const q = Math.min(Math.max(p, 0), 1)
    if (q < 0.001) {
      island.style.removeProperty('--radius')
      island.style.removeProperty('--shoulder')
      return
    }
    const base = island.hasAttribute('data-wrap') ? 14 : 16
    island.style.setProperty('--radius', `${(base + (CORNER.open - base) * q).toFixed(2)}px`)
    island.style.setProperty('--shoulder', `${(SHOULDER.compact + (SHOULDER.open - SHOULDER.compact) * q).toFixed(2)}px`)
  })

  // Time-based frames (the fake clock in the tests drives these too).
  function tween (ms, paint) {
    return new Promise((resolve) => {
      const t0 = performance.now()
      const step = () => {
        const t = Math.min(1, Math.max(0, (performance.now() - t0) / ms))
        paint(t)
        if (t < 1) requestAnimationFrame(step)
        else resolve()
      }
      requestAnimationFrame(step)
    })
  }

  const rowsOf = (section) => (section ? [...section.children].filter((n) => !n.hidden && n.getClientRects().length > 0) : [])

  function cancelRows () {
    for (const t of rowTimers) clearTimeout(t)
    for (const sp of rowSprings) sp.stop()
    rowTimers = []
    rowSprings = []
  }

  function runHeight (from, to, spring, done) {
    if (heightRun) heightRun.stop()
    heightRun = null
    if (!Motion || reducedMotion() || Math.abs(from - to) < 1) {
      clip.style.height = ''
      done()
      return
    }
    clip.style.height = px(from)
    heightRun = Motion.createSpring({
      value: from,
      spring,
      reduced: reducedMotion,
      onUpdate: (h) => { clip.style.height = px(Math.max(0, h)) },
      onRest: () => { heightRun = null; done() },
    })
    heightRun.setTarget(to)
  }

  function naturalHeight () {
    const was = clip.style.height
    clip.style.height = ''
    const h = clip.offsetHeight
    clip.style.height = was
    return h
  }

  // Bumped on every open: a close still fading out the old content must not
  // touch the content that is coming back in.
  let shellGen = 0
  let closedByMain = false

  function openShell (section) {
    cancelRows()
    shellGen++
    closedByMain = false
    exiting = null
    contentOut = false
    const from = clip.offsetHeight
    for (const s of [card, compose]) s.hidden = s !== section
    openSection = section
    shellOpen = true
    const rows = rowsOf(section)
    widthSpring.setSpring(SPRING_OPEN)
    openness.setSpring(SPRING_OPEN)
    openness.setTarget(1)
    if (reducedMotion() || !Motion) {
      for (const row of rows) look(row, { opacity: 1, scale: 1, blur: 0 })
      clip.style.height = ''
      section.style.opacity = '0'
      tween(FADE_MS, (t) => { section.style.opacity = t >= 1 ? '' : String(t) })
    } else {
      for (const row of rows) look(row, { opacity: 0, scale: 1, blur: SWAP_IN.blur })
      runHeight(from, naturalHeight(), SPRING_OPEN, () => { if (shellOpen) clip.style.height = '' })
      rows.forEach((row, i) => {
        rowTimers.push(setTimeout(() => {
          const sp = Motion.createSpring({
            value: 0,
            spring: SPRING_CONTENT,
            reduced: reducedMotion,
            onUpdate: (p) => look(row, { opacity: Math.min(1, p), scale: 1, blur: SWAP_IN.blur * Math.max(0, 1 - p) }),
            onRest: () => look(row, { opacity: 1, scale: 1, blur: 0 }),
          })
          rowSprings.push(sp)
          sp.setTarget(1)
        }, CONTENT_DELAY_MS + i * ROW_STAGGER_MS))
      })
    }
    if (section === compose && layout.focused) {
      rowTimers.push(setTimeout(() => composeEls.input.focus(), reducedMotion() ? 0 : CONTENT_DELAY_MS))
    }
  }

  // The rows leave together over CONTENT_EXIT_MS (fading, blurring).
  function exitContent () {
    if (exiting) return exiting
    cancelRows()
    const rows = rowsOf(openSection)
    const ms = reducedMotion() || !Motion ? FADE_MS : CONTENT_EXIT_MS
    const gen = shellGen
    exiting = tween(ms, (t) => {
      if (gen !== shellGen) return
      for (const row of rows) look(row, { opacity: 1 - t, scale: 1, blur: reducedMotion() ? 0 : SWAP_OUT.blur * t })
    }).then(() => { if (gen === shellGen) contentOut = true })
    return exiting
  }

  function closeShell () {
    if (!shellOpen) return
    shellOpen = false
    const from = clip.offsetHeight
    const to = bar.offsetHeight
    widthSpring.setSpring(SPRING_CLOSE)
    openness.setSpring(SPRING_CLOSE)
    openness.setTarget(0)
    refresh()
    runHeight(from, to, SPRING_CLOSE, () => {
      if (shellOpen) return
      for (const s of [card, compose]) {
        s.hidden = true
        s.style.opacity = ''
        for (const row of rowsOf(s)) look(row, { opacity: 1, scale: 1, blur: 0 })
      }
      for (const row of [...card.children, ...compose.children]) look(row, { opacity: 1, scale: 1, blur: 0 })
      openSection = null
      exiting = null
      contentOut = false
      clip.style.height = ''
      widthSpring.setSpring(SPRING.shape)
      reportHeight()
    })
  }

  // Esc, or a second click: the content out first, then main closes the
  // shell (cma-island:layout with expanded false).
  function closeOpen () {
    if (!layout.expanded) return api.collapse()
    const gen = shellGen
    exitContent().then(() => { if (gen === shellGen) api.collapse() })
  }

  // --- The Manager composer --------------------------------------------------
  const composeEls = {
    avatar: $('[data-role="manager-avatar"]'),
    name: $('[data-role="manager-name"]'),
    about: $('[data-role="manager-about"]'),
    lines: $('[data-role="lines"]'),
    form: $('[data-role="composer"]'),
    input: $('[data-role="input"]'),
    mic: $('[data-role="mic"]'),
    send: $('[data-role="send"]'),
    open: $('[data-role="compose-open"]'),
    actions: $('[data-role="compose-actions"]'),
    tasks: $('[data-role="compose-tasks"]'),
    tasksCount: $('[data-role="tasks-count"]'),
    tasksList: $('[data-role="tasks"]'),
    sessionOpen: $('[data-role="session-open"]'),
    sessionReset: $('[data-role="session-reset"]'),
    interrupted: $('[data-role="interrupted"]'),
  }
  // Interrupted work's Resume (chat-interrupted.js): which one is going, and
  // what the server said when it refused.
  let resumingId = null
  let resumeError = null
  let interruptedKey = null

  function renderInterrupted (cv) {
    const box = composeEls.interrupted
    if (!box || !window.ChatInterrupted) return
    const items = Array.isArray(cv && cv.interrupted) ? cv.interrupted : []
    if (resumeError && !items.length) resumeError = null
    const key = JSON.stringify([items, resumingId, resumeError])
    if (key === interruptedKey) return
    interruptedKey = key
    box.textContent = ''
    box.hidden = items.length === 0
    if (!items.length) return
    box.append(window.ChatInterrupted.interruptedNodes(items, document, { onResume: resume, busyId: resumingId }))
    if (resumeError) {
      const line = document.createElement('div')
      line.className = 'compose-error chat-interrupted__error'
      line.setAttribute('role', 'alert')
      line.textContent = resumeError
      box.append(line)
    }
  }

  async function resume (pieceId) {
    if (resumingId || typeof api.resume !== 'function') return
    resumingId = pieceId
    resumeError = null
    renderInterrupted(composerState)
    const result = await api.resume(pieceId).catch(() => null)
    resumingId = null
    resumeError = result && result.ok ? null : (result && result.error) || 'Couldn’t resume that. Try again, or open in app.'
    interruptedKey = null
    renderInterrupted(composerState)
    reportHeight()
  }
  const COMPOSE_ERRORS = {
    send: 'Couldn’t send that. Try again, or open in app.',
    timeout: 'No reply yet. Open in app to keep going.',
  }
  let composerState = null
  let sending = false
  // What Enter just sent, drawn at once (the sent line and the typing dots)
  // until main's own push for it arrives (cv.pending) or the send settles.
  let pendingText = null
  let mainHasPending = false
  let replyEl = null
  let replyId = null
  let revealFrame = 0
  let replyStreamed = false
  let replyBody = null
  let tasksOpen = false
  let sessionTail = null

  const line = (className, text) => el('p', className, text)

  // A bubble's words and attachments. The Manager's replies are markdown
  // (chat-markdown.js: safe nodes only, links to main, Copy through main);
  // plain text stays one text node, so a streaming reply patches in place.
  // Attachments are thumbnails and file cards (chat-attachments.js), names
  // only. `bodies` keeps each bubble's text (its textContent is not, once
  // drawn as markdown).
  const md = window.ChatMarkdown
  const att = window.ChatAttachments
  // The Manager's action tags never show, even from an older server or cut
  // off mid-stream (chat-directives.js; main takes them out first too).
  const directives = window.ChatDirectives
  // A reply's action cards (chat-actions.js): Open sends main the card's id.
  const cardsApi = window.ChatActions
  // Voice memos (voice-memo-view.js): one bubble per message, kept, so a
  // memo that is playing survives the composer being drawn again.
  const memoApi = window.VoiceMemoView
  const memoNodes = new Map()
  function memoBubble (messageId, memo) {
    let node = memoNodes.get(messageId)
    if (!node) {
      node = memoApi.memoNode(memo, document, { load: () => (typeof api.voiceMemo === 'function' ? api.voiceMemo(messageId) : Promise.resolve(null)) })
      memoNodes.set(messageId, node)
    }
    return node
  }
  const openAction = (id) => api.openAction && api.openAction(id)
  // A reply's notice ("Your Claude login … expired" + Sign in again): the
  // button sends main the message's id.
  // The one-line notice sends the message id; the recovery card, an action id too.
  const noticeAction = (id, actionId) => (!api.noticeAction ? null : actionId === undefined ? api.noticeAction(id) : api.noticeAction(id, actionId))
  const mdOptions = { onCopy: (text) => api.copy && api.copy(text), onLink: (href) => api.openLink && api.openLink(href) }
  const openAttachment = (url) => api.openAttachment && api.openAttachment(url)
  const bodies = new WeakMap()
  const painted = new WeakMap()
  const bodyOf = (node) => (bodies.has(node) ? bodies.get(node) : node.textContent)
  // The card under a link in a bubble (link-previews.js), both sides, once
  // the message is finished (never while it streams or is revealed); main
  // asks the server. The lines are drawn afresh on every change, so a card
  // comes back from the page's cache at once, without a fetch or a fade.
  const previews = window.LinkPreviews && typeof api.linkPreview === 'function'
    ? window.LinkPreviews.createLinkPreviews({
      fetch: (url) => api.linkPreview(url),
      doc: document,
      onLink: mdOptions.onLink,
      onChange: () => { followReply(); reportHeight() },
    })
    : null
  const BUBBLE = /\bis-(?:mine|sent|theirs|reply)\b/
  const MINE = /\bis-(?:mine|sent)\b/
  // What a bubble's link previews read: its words, and whether it is
  // finished. The cards go right after the bubble, so they are attached once
  // it is in place (attachPreviews, after the lines are drawn; at once for
  // the reply, which stays in place while it streams).
  const previewOf = new WeakMap()
  function attachPreviews (node) {
    const p = previews && previewOf.get(node)
    if (p && node.parentNode) previews.attach(node, p.text, { settled: p.settled, side: MINE.test(node.className) ? 'user' : 'assistant' })
  }
  function paintLine (node, text, attachments = null, markdown = false, streaming = false, actions = null, notice = null, memo = null) {
    const changed = paintLineBody(node, text, attachments, markdown, streaming, actions, notice, memo)
    const ready = memo && memo.memo && memo.memo.state === 'ready'
    if (previews && !ready && BUBBLE.test(node.className)) {
      const raw = String(text || '')
      previewOf.set(node, { text: markdown && directives ? directives.strip(raw, { streaming }) : raw, settled: !streaming })
      attachPreviews(node)
    } else previewOf.delete(node)
    return changed
  }
  function paintLineBody (node, text, attachments = null, markdown = false, streaming = false, actions = null, notice = null, memo = null) {
    const raw = String(text || '')
    // A ready voice memo is the audio bubble in place of the words.
    if (memo && memo.memo && memo.memo.state === 'ready' && memoApi) {
      const memoSig = `memo\u0000${memo.id}`
      bodies.set(node, raw)
      if (painted.get(node) === memoSig) return false
      painted.set(node, memoSig)
      node.classList.add('has-voice-memo')
      node.replaceChildren(memoBubble(memo.id, memo.memo))
      return true
    }
    const status = memo && memo.memo && memoApi ? memoApi.memoStatusNode(memo.memo, document) : null
    const body = markdown && directives ? directives.strip(raw, { streaming }) : raw
    const list = Array.isArray(attachments) && attachments.length ? attachments : null
    const acts = markdown && Array.isArray(actions) && actions.length ? actions : null
    const note = markdown && notice && typeof notice.text === 'string' ? notice : null
    const sig = `${markdown ? 1 : 0}\u0000${body}\u0000${list ? JSON.stringify(list.map((a) => [a.url, a.preview && a.preview.length, a.name])) : ''}\u0000${acts ? JSON.stringify(acts) : ''}\u0000${note ? JSON.stringify(note) : ''}\u0000${status ? status.textContent : ''}`
    bodies.set(node, raw)
    if (painted.get(node) === sig) return false
    painted.set(node, sig)
    const rich = Boolean(markdown && md && md.hasMarkdown(body))
    node.classList.toggle('is-md', rich)
    const cards = list && att ? att.attachmentNodes(list, document, { onOpen: openAttachment }) : null
    const actionCards = acts && cardsApi ? cardsApi.actionNodes(acts, document, { onOpen: openAction }) : null
    node.classList.toggle('has-actions', Boolean(actionCards))
    const noticeRow = note && cardsApi ? cardsApi.noticeNode(note, document, { onAction: noticeAction }) : null
    if (!rich && !cards && !actionCards && !noticeRow && !status) {
      const first = node.firstChild
      if (first && first.nodeType === 3 && !first.nextSibling) { if (first.data !== body) first.data = body } else node.textContent = body
      return true
    }
    const parts = rich ? [md.render(body, document, mdOptions)] : body ? [document.createTextNode(body)] : []
    node.replaceChildren(...parts, ...(status ? [status] : []), ...(cards ? [cards] : []), ...(actionCards ? [actionCards] : []), ...(noticeRow ? [noticeRow] : []))
    return true
  }
  function messageLine (className, text, attachments, markdown, actions = null, notice = null, memo = null) {
    const node = el('div', className)
    paintLine(node, text, attachments, markdown, false, actions, notice, memo)
    return node
  }

  // A reply with a code block (a ``` fence) or a table (a | row over a
  // |---| rule) is marked is-rich; it stays in the same bubble, at the same
  // max width as every other.
  const RICH = /(^|\n)\s*```|^\s*\|.*\|\s*\n\s*\|[\s:|-]*-[\s:|-]*\|\s*$/m
  const isRich = (text) => RICH.test(String(text || ''))
  // Runs, as chat-format.js marks the dock's bubbles: is-group-start on the
  // first bubble of a speaker's run, is-group-end on its last.
  // The typing bubble and the error row are not bubbles of a run.
  const SIDE = { 'is-mine': 'user', 'is-sent': 'user', 'is-theirs': 'assistant', 'is-reply': 'assistant' }
  const sideOf = (node) => { for (const c of node.classList) if (SIDE[c]) return SIDE[c]; return null }
  function markRuns (nodes, replyBody) {
    let prev = null
    for (const node of nodes) {
      const side = sideOf(node)
      if (!side) { prev = null; continue }
      // The reply by its whole text: one being revealed is still short.
      const body = node === replyEl && replyBody != null ? replyBody : bodyOf(node)
      node.classList.toggle('is-rich', isRich(body))
      const shape = window.ChatFormat && !node.querySelector('.msg-attachments, .msg-actions, .msg-notice') ? window.ChatFormat.bubbleShape(body) : null
      node.classList.toggle('is-short', shape === 'short')
      node.classList.toggle('is-emoji', shape === 'emoji')
      const start = !prev || sideOf(prev) !== side
      node.classList.toggle('is-group-start', start)
      node.classList.add('is-group-end')
      if (prev && !start) prev.classList.remove('is-group-end')
      prev = node
    }
  }

  // A long reply scrolls inside the lines area (island.css): keep the newest
  // words in view while it is written, unless the user has scrolled up.
  // Instead of snapping scrollTop = scrollHeight on every reveal tick (which
  // jumps with each new line), the box glides toward the bottom over
  // animation frames, easing ~30% of the remaining gap per 16ms, and lands
  // exactly at the end. A reader who scrolled up is left where they are.
  const FOLLOW_EASE = 0.3
  let followFrame = 0
  let followAt = 0
  let autoScrollTop = null
  function followStep (now) {
    followFrame = 0
    const box = composeEls.lines
    if (!box || box.dataset.pinned === 'false') return
    const target = Math.max(0, box.scrollHeight - box.clientHeight)
    const gap = target - box.scrollTop
    if (gap <= 0.5) {
      if (gap !== 0) { autoScrollTop = target; box.scrollTop = target }
      return
    }
    const dt = followAt ? Math.min(64, Math.max(1, now - followAt)) : 16
    followAt = now
    const next = reducedMotion() ? target : Math.min(target, box.scrollTop + Math.max(1, gap * (1 - Math.pow(1 - FOLLOW_EASE, dt / 16))))
    autoScrollTop = next
    box.scrollTop = next
    if (target - box.scrollTop > 0.5) followFrame = requestAnimationFrame(followStep)
    else if (box.scrollTop !== target) { autoScrollTop = target; box.scrollTop = target }
  }
  function followReply () {
    const box = composeEls.lines
    if (!box || box.dataset.pinned === 'false') {
      if (followFrame) cancelAnimationFrame(followFrame)
      followFrame = 0
      return
    }
    if (followFrame) return
    followAt = 0
    followFrame = requestAnimationFrame(followStep)
  }
  composeEls.lines.addEventListener('scroll', () => {
    const box = composeEls.lines
    // Our own glide moves scrollTop too: only the reader's scrolls re-pin.
    if (autoScrollTop != null && Math.abs(box.scrollTop - autoScrollTop) < 1.5) { autoScrollTop = null; return }
    autoScrollTop = null
    // Following while within 80px of the bottom (ReplyReveal.FOLLOW_SLACK).
    box.dataset.pinned = String(box.scrollHeight - box.scrollTop - box.clientHeight < (window.ReplyReveal?.FOLLOW_SLACK ?? 80))
  }, { passive: true })

  // --- Tasks: what is in progress on the workspace (composerPayload.running)
  function setTasksOpen (open) {
    tasksOpen = open
    composeEls.tasks.setAttribute('aria-expanded', String(open))
    composeEls.tasksList.hidden = !open
    // The list takes the lines' place while it is open.
    composeEls.lines.hidden = open
    reportHeight()
  }
  function renderTasks (running) {
    const rows = Array.isArray(running) ? running : []
    composeEls.tasksCount.hidden = rows.length === 0
    composeEls.tasksCount.textContent = rows.length ? String(Math.min(rows.length, 99)) : ''
    composeEls.tasks.setAttribute('aria-label', rows.length ? `Tasks, ${rows.length} running` : 'Tasks, nothing running')
    if (!rows.length) {
      composeEls.tasksList.replaceChildren(el('p', 'compose-tasks-empty', 'Nothing is running right now.'))
      return
    }
    composeEls.tasksList.replaceChildren(...rows.map((t) => {
      const b = el('button', 'compose-task')
      b.type = 'button'
      b.disabled = t.openable === false
      b.title = t.openable === false ? t.title : `Open “${t.title}” in the app`
      const dot = el('span', 'compose-task-dot')
      dot.setAttribute('aria-hidden', 'true')
      b.append(dot, el('span', 'compose-task-title', t.title), el('span', 'compose-task-meta', t.meta))
      b.addEventListener('click', () => { if (typeof api.openTask === 'function') api.openTask(t.id) })
      return b
    }))
  }
  composeEls.tasks.addEventListener('click', () => setTasksOpen(!tasksOpen))

  // Grok parity P6: "Stop all work" — a quiet text button while the
  // Manager's thread has running items with their own Stop, confirmed in
  // place: "Stop 3 running tasks?" Stop / Keep going (focus on Keep going).
  // Main stops each one it was shown (cma-island:stop-all); the reply being
  // written is Stop reply's.
  const stopAllEl = el('div', 'compose-row compose-stopall')
  stopAllEl.hidden = true
  composeEls.interrupted.after(stopAllEl)
  let stopAllCount = 0
  let stopAllAsking = false
  let stopAllBusy = false
  function renderStopAll (count) {
    const n = Number(count) > 0 && typeof api.stopAll === 'function' ? Number(count) : 0
    if (!n) stopAllAsking = false
    const key = `${n}:${stopAllAsking}:${stopAllBusy}`
    if (stopAllEl.dataset.key === key) return
    stopAllEl.dataset.key = key
    stopAllCount = n
    stopAllEl.hidden = !n
    if (!n) return stopAllEl.replaceChildren()
    if (!stopAllAsking) {
      const b = el('button', 'btn-link compose-stopall-btn', 'Stop all work')
      b.type = 'button'
      b.addEventListener('click', () => { stopAllAsking = true; renderStopAll(stopAllCount); stopAllEl.querySelector('[data-keep]')?.focus() })
      return stopAllEl.replaceChildren(b)
    }
    const q = el('span', 'compose-stopall-q', n === 1 ? 'Stop 1 running task?' : `Stop ${n} running tasks?`)
    const yes = el('button', 'btn-link compose-stopall-btn', 'Stop')
    yes.type = 'button'
    yes.disabled = stopAllBusy
    yes.addEventListener('click', async () => {
      stopAllBusy = true
      renderStopAll(stopAllCount)
      try { await api.stopAll() } catch {} finally { stopAllBusy = false; stopAllAsking = false; renderStopAll(stopAllCount); composeEls.input.focus() }
    })
    const keep = el('button', 'btn-link', 'Keep going')
    keep.type = 'button'
    keep.dataset.keep = ''
    keep.addEventListener('click', () => { stopAllAsking = false; renderStopAll(stopAllCount); composeEls.input.focus() })
    stopAllEl.replaceChildren(q, yes, keep)
  }

  // The typing bubble: a reply bubble with three 6px dots; the words are
  // its label only. Kept across renders while the reply is awaited, so the
  // dots keep their rhythm instead of restarting on every push.
  let typingEl = null
  function typingDots () {
    if (typingEl) return typingEl
    const node = el('span', 'compose-typing')
    node.setAttribute('role', 'status')
    node.setAttribute('aria-label', 'The Manager is replying')
    node.append(el('span'), el('span'), el('span'))
    typingEl = node
    return node
  }

  // Over the dots, the working row (chat-format.js workingLine, the dock's
  // quick chat has the same): the Manager's face, ONE line — the current
  // step only, "Thinking" until there is one — the time since it began
  // (after 10s) and the model as a tertiary caption. Kept across renders;
  // a new step re-keys the line so it rises in.
  let workEl = null
  let workStart = 0
  let workTimer = 0
  function workingRow (working, manager) {
    const format = window.ChatFormat
    const view = format ? format.workingView(working) : null
    const text = format ? format.workingLine(view) : 'Thinking'
    if (!workEl) {
      workEl = el('div', 'compose-work')
      workEl.setAttribute('role', 'status')
      const face = el('span', 'avatar')
      face.setAttribute('aria-hidden', 'true')
      const elapsed = el('span', 'working-elapsed')
      elapsed.hidden = true
      workEl.append(face, el('span', 'working-line'), elapsed)
      workStart = Date.now()
      workTimer = setInterval(tickWork, 1000)
    }
    const face = workEl.querySelector('.avatar')
    if (manager && face.dataset.sig !== JSON.stringify(manager)) {
      face.dataset.sig = JSON.stringify(manager)
      avatars.paint(face, manager)
    }
    const old = workEl.querySelector('.working-line')
    if (old.textContent !== text) old.replaceWith(el('span', 'working-line', text))
    workEl.setAttribute('aria-label', text)
    let model = workEl.querySelector('.working-model')
    const name = view && view.model
    if (name) {
      if (!model) {
        model = el('span', 'working-model')
        model.setAttribute('role', 'note')
        workEl.append(model)
      }
      if (model.textContent !== name) model.textContent = name
      model.setAttribute('aria-label', `Model: ${name}`)
    } else if (model) model.remove()
    tickWork()
    return workEl
  }
  function tickWork () {
    if (!workEl) return
    const format = window.ChatFormat
    const label = format ? format.elapsedLabel(Date.now() - workStart) : ''
    const node = workEl.querySelector('.working-elapsed')
    node.hidden = !label
    if (node.textContent !== label) node.textContent = label
  }
  function dropWorking () {
    clearInterval(workTimer)
    workTimer = 0
    workEl = null
    typingEl = null
  }

  // A reply that arrives whole (the poll fallback) comes in as if typed:
  // at least 90 characters a second, never more than ~1.5s in all. Reduced
  // motion: all at once.
  // The reply's action cards come in once its words are all there
  // (replyActions: the latest the composer view had for it).
  let replyActions = null
  let replyNotice = null
  let replyMemo = null
  let revealing = false
  // How far the reply's reveal has got, in characters of its text.
  let revealShown = 0
  // Word by word, never half-open markdown, at least 40 chars/s and never more
  // than 600ms behind what has arrived (reply-reveal.js, Parity P12). A reply
  // that streams in continues from where it was: only the new words come in.
  // A code block or table appears whole and fades in over 120ms
  // (--motion-fast on the web). The bubble is re-rendered every frame, so
  // the fade is carried across renders by a negative animation-delay.
  let blockSeenAt = []
  function fadeNewBlocks (node, now) {
    node.querySelectorAll('pre, table').forEach((block, i) => {
      if (blockSeenAt[i] == null) blockSeenAt[i] = now
      const elapsed = now - blockSeenAt[i]
      if (elapsed >= 120) return
      block.classList.add('rr-block-in')
      block.style.animationDelay = `-${Math.round(elapsed)}ms`
    })
  }

  function reveal (node, text, { from = 0, streaming = false, attachments = null } = {}) {
    cancelAnimationFrame(revealFrame)
    const RR = window.ReplyReveal
    const settledExtras = (live) => (live ? [null, null, null] : [replyActions, replyNotice, replyMemo])
    if (reducedMotion() || !RR) {
      revealing = false
      revealShown = text.length
      paintLine(node, text, attachments, true, streaming, ...settledExtras(streaming))
      return
    }
    revealing = true
    // A settling reply finishes what is left on the quicker settle deadline.
    const left = from > 0 && !streaming ? RR.SETTLE_CATCH_UP_MS : RR.CATCH_UP_MS
    let state = { shown: Math.min(Math.max(0, from), text.length), carry: 0, left }
    let last = null
    if (!state.shown) paintLine(node, '', null, true, true)
    const step = (now) => {
      const dt = last == null ? 16 : Math.min(250, now - last)
      last = now
      state = RR.step(state, text, dt)
      revealShown = state.shown
      revealing = state.shown < text.length
      const live = revealing || streaming
      paintLine(node, revealing ? RR.safePrefix(text, state.shown) : text, revealing ? null : attachments, true, live, ...settledExtras(live))
      fadeNewBlocks(node, now)
      followReply()
      reportHeight()
      if (revealing) revealFrame = requestAnimationFrame(step)
    }
    revealFrame = requestAnimationFrame(step)
  }

  // Grok parity P6: while a reply is on its way or being written, Send is
  // the same-size square "Stop reply" (tooltip "Stop reply (Esc)"); Esc in
  // the field does the same. It stops only the reply (main: cma-island:
  // stop-reply); the running work goes on.
  const replyRunning = () => Boolean(composerState && (composerState.awaiting || composerState.reply?.streaming === true)) && typeof api.stopReply === 'function'
  const sendGlyph = [...composeEls.send.childNodes]
  const stopGlyph = (() => {
    const ns = 'http://www.w3.org/2000/svg'
    const svg = document.createElementNS(ns, 'svg')
    svg.setAttribute('viewBox', '0 0 16 16')
    svg.setAttribute('width', '14')
    svg.setAttribute('height', '14')
    svg.setAttribute('aria-hidden', 'true')
    svg.setAttribute('focusable', 'false')
    const rect = document.createElementNS(ns, 'rect')
    for (const [k, v] of Object.entries({ x: '3.5', y: '3.5', width: '9', height: '9', rx: '2', fill: 'currentColor' })) rect.setAttribute(k, v)
    svg.append(rect)
    return svg
  })()
  let stopMode = false
  let stopping = false
  function updateComposerButtons () {
    const hasText = composeEls.input.value.trim().length > 0 || Boolean(slashChip) || Boolean(composerState?.attachments?.screenshot) || Boolean(composerState?.attachments?.files?.length)
    const stop = replyRunning()
    if (stop !== stopMode) {
      stopMode = stop
      const send = composeEls.send
      send.classList.toggle('is-stop', stop)
      send.replaceChildren(...(stop ? [stopGlyph] : sendGlyph))
      send.setAttribute('aria-label', stop ? 'Stop reply' : 'Send')
      if (stop) { send.title = 'Stop reply (Esc)'; send.dataset.stopReply = '' } else { send.removeAttribute('title'); delete send.dataset.stopReply }
    }
    composeEls.send.disabled = stop ? stopping : (!hasText || sending || Boolean(composerState?.awaiting))
  }
  async function stopReply () {
    if (!stopMode || stopping) return
    stopping = true
    updateComposerButtons()
    try { await api.stopReply() } catch {} finally { stopping = false; updateComposerButtons() }
  }

  // The state with what was just sent on top, before main has said so: the
  // exchange shown so far moves up into the session, and the sent line waits
  // with the dots under it.
  function withPending (cv) {
    if (pendingText === null || mainHasPending) return cv
    const history = Array.isArray(cv.history) ? [...cv.history] : []
    if (cv.sent) history.push({ role: 'user', body: cv.sent.body })
    if (cv.sent && cv.reply) history.push({ role: 'assistant', body: cv.reply.body })
    return { ...cv, history, sent: { body: pendingText }, awaiting: true, reply: null, error: null }
  }

  // Grok Bot incoming reply feel: a reply taking the typing bubble's place
  // settles in over 180ms (translateY(6px) scale(.985) -> none) while a
  // ghost of the typing bubble lifts 4px and fades over 120ms; any other
  // new assistant line settles over 200ms from translateY(8px). Lines are
  // kept in place across renders (syncLines), so an entrance never restarts.
  const TYPING_EXIT_MS = 120
  let replyBorn = false
  let historySeen = null
  function markIncoming (node, handoff) {
    if (reducedMotion()) return
    node.classList.add(handoff ? 'is-handoff-in' : 'is-incoming')
  }
  function exitThinking (node) {
    if (!node || node.parentNode !== composeEls.lines) return
    if (reducedMotion()) { node.remove(); return }
    const ghost = node.cloneNode(true)
    // Its own classes: the ghost is a picture of the thinking bubble, not
    // the thinking bubble (which is gone once the reply is here).
    ghost.className = [...node.classList].map((c) => c + '-ghost').join(' ') + ' is-thinking-exit'
    ghost.setAttribute('aria-hidden', 'true')
    ghost.removeAttribute('role')
    ghost.style.left = node.offsetLeft + 'px'
    ghost.style.top = node.offsetTop + 'px'
    ghost.style.width = node.offsetWidth + 'px'
    composeEls.lines.append(ghost)
    setTimeout(() => ghost.remove(), TYPING_EXIT_MS + 40)
  }
  // Put exactly these nodes, in this order, in the lines box, moving only
  // what is out of place (replaceChildren would detach every line and
  // restart its CSS animation). Exit ghosts live outside the box.
  function syncLines (box, nodes) {
    const keep = new Set(nodes)
    for (const child of [...box.children]) if (!keep.has(child) && !child.classList.contains('is-thinking-exit')) child.remove()
    let cursor = box.firstChild
    for (const node of nodes) {
      if (node === cursor) cursor = cursor.nextSibling
      else box.insertBefore(node, cursor)
    }
  }

  function renderComposer (state) {
    if (!state || typeof state !== 'object') return
    replyBorn = false
    composerState = state
    if (state.pending && pendingText !== null) mainHasPending = true
    const cv = withPending(state)
    renderInterrupted(cv)
    if (cv.manager) {
      avatars.paint(composeEls.avatar, cv.manager)
      composeEls.name.textContent = cv.manager.name || 'Manager'
      if (composeEls.about) {
        composeEls.about.textContent = cv.manager.about || ''
        composeEls.about.title = cv.manager.about || ''
        composeEls.about.hidden = !cv.manager.about
      }
      window.CmaComposer.paintSend(composeEls.form.querySelector('.composer-pill'), cv.manager.avatar_color)
    }
    // The session so far, both sides, whole; then what was just sent and its
    // reply (kept as one element, so a streaming reply grows in place).
    const nodes = []
    const history = Array.isArray(cv.history) ? cv.history : []
    for (const m of history) {
      const mine = m.role === 'user'
      nodes.push(messageLine(mine ? 'compose-line is-mine' : 'compose-line is-theirs', mine || !md || !md.citeLinks ? m.body : md.citeLinks(m.body, m.sources), m.attachments, !mine, mine ? null : m.actions, mine ? null : m.notice, !mine && m.voice_memo ? { id: m.id, memo: m.voice_memo } : null))
    }
    if (!cv.sent) {
      replyEl = null
      replyId = null
    } else {
      // The sent line: the words, and the files going up with them (main's
      // `outgoing` thumbnails until the server's own come back).
      nodes.push(messageLine('compose-line is-sent', cv.sent.body, cv.sent.attachments || cv.outgoing, false))
      if (cv.reply) {
        replyActions = Array.isArray(cv.reply.actions) && cv.reply.actions.length ? cv.reply.actions : null
        replyNotice = cv.reply.notice || null
        replyMemo = cv.reply.voice_memo ? { id: cv.reply.id, memo: cv.reply.voice_memo } : null
        if (cv.reply.id !== replyId || !replyEl) {
          replyId = cv.reply.id
          replyEl = messageLine('compose-line is-reply', '', null, true)
          replyBorn = true
          // Streaming in (the server's beats as they are written): what has
          // arrived is just there. A reply that arrives whole is revealed.
          replyStreamed = cv.reply.streaming === true
          replyBody = cv.reply.body
          revealShown = 0
          blockSeenAt = []
          reveal(replyEl, cv.reply.body, { streaming: replyStreamed, attachments: cv.reply.attachments })
        } else if (!replyStreamed && !revealing) {
          // Revealed already; its cards may come with a later view.
          if (paintLine(replyEl, cv.reply.body, cv.reply.attachments, true, false, replyActions, replyNotice, replyMemo)) reportHeight()
        } else if (replyStreamed && (cv.reply.body !== replyBody || revealing)) {
          // The same reply, grown: the reveal carries on from where it was,
          // so only the new words come in and nothing re-types (Parity P12).
          replyBody = cv.reply.body
          reveal(replyEl, cv.reply.body, { from: revealShown, streaming: cv.reply.streaming === true, attachments: cv.reply.attachments })
        } else if (replyStreamed) {
          // Settled with the text already shown: set in place. (The same text
          // settling repaints too: a tag held back while streaming is let go.)
          if (paintLine(replyEl, cv.reply.body, cv.reply.attachments, true, cv.reply.streaming === true, replyActions, cv.reply.streaming === true ? null : replyNotice, cv.reply.streaming === true ? null : replyMemo)) reportHeight()
        }
        replyEl.toggleAttribute('data-streaming', cv.reply.streaming === true)
        nodes.push(replyEl)
      } else if (cv.awaiting) {
        nodes.push(workingRow(cv.working, cv.manager), typingDots())
      }
    }
    const hadTyping = Boolean(typingEl && typingEl.parentNode === composeEls.lines)
    const typingWas = typingEl
    if (!(cv.sent && !cv.reply && cv.awaiting)) dropWorking()
    if (cv.error && COMPOSE_ERRORS[cv.error]) nodes.push(line('compose-line is-error', COMPOSE_ERRORS[cv.error]))
    // New assistant lines since the last render (a session gaining a reply
    // that is already finished, say) settle in too.
    const before = historySeen
    historySeen = new Set(history.map((m) => String(m.id ?? '')))
    const freshHistory = []
    if (before) {
      let k = 0
      for (const m of history) {
        if (m.role === 'user') continue
        if (!before.has(String(m.id ?? ''))) freshHistory.push(k)
        k++
      }
    }
    markRuns(nodes, cv.sent && cv.reply ? cv.reply.body : null)
    const handoff = replyBorn && hadTyping
    if (replyBorn && cv.reply) exitThinking(typingWas)
    syncLines(composeEls.lines, nodes)
    if (replyBorn && replyEl) markIncoming(replyEl, handoff)
    if (freshHistory.length) {
      const theirs = nodes.filter((n) => n.classList.contains('is-theirs'))
      for (const i of freshHistory) if (theirs[i]) markIncoming(theirs[i], false)
    }
    for (const node of nodes) attachPreviews(node)
    // Newest at the bottom, in view: whenever the session gains a message
    // (or is reset) the box goes back to the end; otherwise a reader who
    // scrolled up stays where they are.
    const tail = `${history.length}:${history.at(-1)?.id || ''}:${cv.sent ? cv.sent.body.length : ''}`
    if (tail !== sessionTail) { sessionTail = tail; delete composeEls.lines.dataset.pinned }
    followReply()
    composeEls.sessionReset.disabled = cv.fresh === true && !cv.sent
    renderTasks(cv.running)
    renderStopAll(cv.stoppable)
    renderAttachments(cv.attachments || {}, cv.revealLabel || 'Show in Folder')
    renderWaiting(cv.waiting)
    updateComposerButtons()
    reportHeight()
  }
  if (typeof api.onComposer === 'function') api.onComposer(renderComposer)

  async function sendComposed () {
    const typed = composeEls.input.value.trim()
    // A "/" chip goes out as plain words: "Write a page: <text>" (slash-menu.js).
    const chip = slashChip
    const text = chip && slash ? slash.chipSentence(chip, typed) : typed
    const attached = Boolean(composerState?.attachments?.screenshot || composerState?.attachments?.files?.length)
    if ((!text && !attached) || sending || composerState?.awaiting) return
    sending = true
    slashMenu?.close()
    // The typed text goes up as the sent line now, with the dots under it;
    // if the send fails it comes back to the field (and the chip with it).
    if (text) {
      pendingText = text
      mainHasPending = false
      composeEls.input.value = ''
      setChip(null)
      autosizeInput()
      renderComposer(composerState || {})
    }
    updateComposerButtons()
    const ok = await Promise.resolve(api.send(text)).catch(() => false)
    sending = false
    pendingText = null
    if (ok) { composeEls.input.value = ''; autosizeInput() } else if (text && !composeEls.input.value) { composeEls.input.value = typed; if (chip) setChip(chip); autosizeInput() }
    if (composerState) renderComposer(composerState)
    updateComposerButtons()
  }
  composeEls.form.addEventListener('submit', (event) => {
    event.preventDefault()
    if (stopMode) return stopReply()
    sendComposed()
  })
  // Esc in the field with a reply running: Stop reply, not close (a menu
  // that takes Esc first — the "/" menu — keeps it).
  composeEls.input.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || event.isComposing || !stopMode) return
    event.preventDefault()
    event.stopPropagation()
    stopReply()
  })
  // Enter sends; Shift+Enter starts a new line. The field is one line at
  // rest and grows with its text up to the shared cap (composer.css), and
  // the window follows it (reportHeight), up to MAX_HEIGHT.
  composeEls.input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault()
      sendComposed()
    }
  })
  const composerField = window.CmaComposer.attach(composeEls.input, { onResize: reportHeight })
  const autosizeInput = () => composerField.sync()

  // The "/" menu (slash-menu.js, Grok parity P1): "/" at the start or after
  // a space lists the Manager's skills, the bots and a few actions, from
  // GET /composer/menu (main asks; a minute's cache there and here). A bot
  // writes "@slug "; a skill or action becomes a 24px chip at the start of
  // the field, sent as plain words. Backspace at the start or × drops it.
  const slash = window.SlashMenu || null
  let slashChip = null
  let slashCache = null
  const slashChipEl = el('span', 'composer-chip')
  slashChipEl.hidden = true
  const slashChipText = el('span', 'composer-chip-label')
  const slashChipX = el('button', 'composer-chip-x', '×')
  slashChipX.type = 'button'
  slashChipX.setAttribute('aria-label', 'Remove')
  slashChipX.addEventListener('click', () => { setChip(null); composeEls.input.focus() })
  slashChipEl.append(slashChipText, slashChipX)
  composeEls.input.before(slashChipEl)
  function setChip (entry) {
    slashChip = entry || null
    slashChipEl.hidden = !slashChip
    if (slashChip) {
      slashChipText.textContent = slash.chipLabel(slashChip)
      slashChipX.setAttribute('aria-label', `Remove ${slashChipText.textContent}`)
    }
    updateComposerButtons()
    autosizeInput()
  }
  const slashMenu = slash && typeof api.composerMenu === 'function'
    ? slash.createSlashMenu({
      input: composeEls.input,
      host: island,
      anchor: composeEls.form.querySelector('.composer-pill'),
      // The island's window stops at 440px (island-window.js MAX_HEIGHT).
      maxBottom: 440,
      load: async () => {
        if (slashCache && Date.now() - slashCache.at < 60_000) return slashCache.menu
        const menu = await api.composerMenu()
        if (menu) slashCache = { menu, at: Date.now() }
        return menu
      },
      onChip: setChip,
      onLayout: reportHeight,
      reducedMotion: () => reducedMotion(),
    })
    : null
  composeEls.input.addEventListener('keydown', (event) => {
    if (event.key !== 'Backspace' || !slashChip || event.isComposing) return
    const input = composeEls.input
    if (input.selectionStart === 0 && input.selectionEnd === 0) { event.preventDefault(); setChip(null) }
  })
  composeEls.input.addEventListener('input', updateComposerButtons)
  // Dictation happens in the app's composer, where the microphone works.
  composeEls.mic.addEventListener('click', () => api.openInApp('manager'))
  composeEls.open.addEventListener('click', () => api.openInApp('manager'))
  // Under the chat: this session in the app (its whole history), and Reset.
  composeEls.sessionOpen.addEventListener('click', () => api.openInApp('manager'))
  composeEls.sessionReset.addEventListener('click', () => {
    if (typeof api.resetSession !== 'function') return
    api.resetSession()
    composeEls.input.focus()
  })
  // A question or approval waiting on the user: since a click on the bar
  // opens the composer, this is the way to its card without hovering.
  function renderWaiting (w) {
    let row = composeEls.lines.parentElement.querySelector('[data-role="waiting"]')
    if (!w) { if (row) row.remove(); return }
    if (!row) {
      row = el('div', 'compose-row chip-row compose-waiting')
      row.dataset.role = 'waiting'
      composeEls.lines.before(row)
    }
    const text = el('span', 'chip-text', `${w.bot} ${w.kind === 'approval' ? 'needs approval' : 'asks'}: ${w.prompt}`)
    const b = el('button', 'btn-link', w.kind === 'approval' ? 'Review' : 'Answer')
    b.type = 'button'
    b.addEventListener('click', () => api.activate())
    row.replaceChildren(text, b)
  }

  // --- Attachments: the chips under the Manager's lines ---------------------
  const attachEl = $('[data-role="attach"]')
  function chipX (what, label) {
    const x = el('button', 'chip-x')
    x.type = 'button'
    x.setAttribute('aria-label', label)
    x.append(icon('close'))
    x.addEventListener('click', () => api.attachment('remove', what))
    return x
  }
  function revealButton (what, label) {
    const b = el('button', 'btn-link', label)
    b.type = 'button'
    b.addEventListener('click', () => api.attachment('reveal', what))
    return b
  }
  function renderAttachments (a, revealLabel) {
    const nodes = []
    if (a.screenshot) {
      const row = el('div', 'chip-row')
      if (a.screenshot.preview) {
        const img = el('img')
        img.alt = ''
        img.src = a.screenshot.preview
        row.append(img)
      }
      row.append(el('span', 'chip-text', a.screenshot.source === 'window' ? 'Screenshot of a window' : 'Screenshot'), chipX('screenshot', 'Remove the screenshot'))
      nodes.push(row)
    }
    // The staged files (attached, dropped, pasted): name, size, thumbnail,
    // remove; then why any was turned away.
    if (att && ((a.files && a.files.length) || (a.refusals && a.refusals.length))) {
      const tray = el('div', 'attach-tray')
      tray.setAttribute('aria-label', 'Files for your next message')
      tray.append(...att.trayNodes(a.files, a.refusals, document, { onRemove: (id) => api.attachment('remove', `file:${id}`) }))
      nodes.push(tray)
    }
    if (a.saved) {
      const row = el('div', 'chip-row')
      const what = a.saved.kind === 'voice' ? 'Voice note saved' : 'Screen recording saved'
      row.append(icon(a.saved.kind === 'voice' ? 'mic' : 'record'), el('span', 'chip-text', `${what} · ${clockText(a.saved.durationMs)}`), revealButton('saved', revealLabel), chipX('saved', 'Dismiss'))
      row.title = a.saved.name
      nodes.push(row)
      nodes.push(el('p', 'chip-hint', 'Kept on this computer: the Manager can’t receive recordings yet.'))
    }
    if (a.notice) {
      const row = el('div', 'notice')
      row.setAttribute('role', 'status')
      row.append(el('p', '', a.notice.message))
      if (a.notice.turnOn) {
        const b = el('button', 'btn', 'Turn on')
        b.type = 'button'
        b.addEventListener('click', () => api.attachment('turn-on', 'notice'))
        row.append(b)
      }
      if (a.notice.settings) {
        const b = el('button', 'btn', 'Open Settings')
        b.type = 'button'
        b.addEventListener('click', () => api.attachment('settings', 'notice'))
        row.append(b)
      }
      row.append(chipX('notice', 'Dismiss'))
      nodes.push(row)
    }
    attachEl.replaceChildren(...nodes)
  }

  // --- Drop and paste files (Grok parity P10) ----------------------------------
  // The web's one way in (configure-my-ai lib/file_drop.js): files dragged
  // anywhere over the island light the whole of it with an 8% blue tint
  // that says "Drop to attach" (depth-counted, so crossing the bubbles never
  // flickers it off); dropped on the pill, the composer opens and takes
  // them. A pasted screenshot is named like the web's
  // ("pasted-<time>.png"); plain text pastes as text. Files are read here
  // (a pasted picture has no file anywhere else) and sent to main, which
  // stages them within the limits (5 files, 20 MB each) and shows the tray.
  const hasFiles = (event) => Array.from(event.dataTransfer?.types || []).includes('Files')
  let dropWaiting = null // files dropped on the pill, for when the composer opens
  async function stageFrom (fileList) {
    if (!att || typeof api.stageFiles !== 'function' || !fileList || !fileList.length) return
    const files = await att.readFiles(fileList, att.LIMITS).catch(() => [])
    if (!files.length) return
    if (layout.composing) return Promise.resolve(api.stageFiles(files)).catch(() => {})
    // On the pill: open the composer, then stage (onLayout below).
    dropWaiting = { files, until: Date.now() + 3000 }
    api.compose()
  }
  function stageWaiting () {
    const w = dropWaiting
    if (!w || !layout.composing) return
    dropWaiting = null
    if (Date.now() <= w.until) Promise.resolve(api.stageFiles(w.files)).catch(() => {})
  }
  const dropOverlay = el('div', 'file-drop-overlay')
  dropOverlay.setAttribute('aria-hidden', 'true')
  dropOverlay.append(el('span', 'file-drop-overlay__label', 'Drop to attach'))
  ;(island.querySelector('.island-clip') || island).append(dropOverlay)
  let dropDepth = 0
  const dropOn = (on) => dropOverlay.classList.toggle('is-on', on)
  island.addEventListener('dragenter', (event) => { if (!hasFiles(event) || !att) return; event.preventDefault(); dropDepth++; dropOn(true) })
  island.addEventListener('dragover', (event) => { if (!hasFiles(event) || !att) return; event.preventDefault(); event.dataTransfer.dropEffect = 'copy' })
  island.addEventListener('dragleave', (event) => { if (!hasFiles(event)) return; dropDepth = Math.max(0, dropDepth - 1); if (!dropDepth) dropOn(false) })
  island.addEventListener('drop', (event) => {
    if (!hasFiles(event)) return
    event.preventDefault()
    dropDepth = 0
    dropOn(false)
    stageFrom(event.dataTransfer.files)
  })
  // A file dropped anywhere else is not a navigation.
  document.addEventListener('dragover', (event) => { if (hasFiles(event)) event.preventDefault() })
  document.addEventListener('drop', (event) => { if (hasFiles(event)) { event.preventDefault(); dropDepth = 0; dropOn(false) } })
  composeEls.input.addEventListener('paste', (event) => {
    const files = att ? att.pastedFiles(event.clipboardData) : []
    if (!files.length) return
    event.preventDefault()
    stageFrom(files)
  })

  // --- The actions menu ("+") -------------------------------------------------
  // The same items as island-actions.js MENU (test/island-actions.test.js
  // keeps the two in step). Main runs them; the page only names one.
  const MENU = [
    { id: 'screenshot', label: 'Screenshot', key: 'S', icon: 'camera', submenu: [
      { id: 'screenshot-display', label: 'Whole screen', key: 'W', icon: 'display' },
      { id: 'screenshot-window', label: 'This window', key: 'T', icon: 'window' },
      { id: 'screenshot-area', label: 'Select area', key: 'A', icon: 'crop' },
    ] },
    { id: 'record', label: 'Record screen', key: 'R', icon: 'record' },
    { id: 'share', label: 'Share what’s on screen with Manager', key: 'H', icon: 'share' },
    { id: 'attach', label: 'Attach file', key: 'F', icon: 'clip' },
    { id: 'voice', label: 'Voice note', key: 'V', icon: 'mic' },
    { id: 'open-app', label: 'Open Manager in app', key: 'O', icon: 'open' },
  ]
  // Grok Bot's menu motion: in over 180ms on cubic-bezier(0.16, 1, 0.3, 1),
  // 0.96 → 1 and fading in from the corner at the trigger; out over 120ms,
  // ease-in. Reduced motion: opacity only, both ways.
  const MENU_MS = 180
  const MENU_OUT_MS = 120
  const menuIn = cubicBezier(0.16, 1, 0.3, 1)
  const menuOut = cubicBezier(0.4, 0, 1, 1)
  const menuEl = $('[data-role="menu"]')
  const trigger = composeEls.actions
  let subEl = null
  let menuBusy = false
  // Bumped by every open and close: a close's fade that a reopen overtook
  // must not hide the menu that is now open.
  let menuSeq = 0
  // Type-ahead: letters typed in quick succession move to the row whose
  // label starts with them (a row's own key letter picks it, as before).
  let typed = ''
  let typedAt = 0

  // cubic-bezier(x1, y1, x2, y2) as t → eased progress (Newton-Raphson on x,
  // with bisection as the fallback), the same curve CSS would draw.
  function cubicBezier (x1, y1, x2, y2) {
    const bx = (t) => ((1 - 3 * x2 + 3 * x1) * t + (3 * x2 - 6 * x1)) * t * t + 3 * x1 * t
    const by = (t) => ((1 - 3 * y2 + 3 * y1) * t + (3 * y2 - 6 * y1)) * t * t + 3 * y1 * t
    const dx = (t) => (3 - 9 * x2 + 9 * x1) * t * t + (6 * x2 - 12 * x1) * t + 3 * x1
    return (x) => {
      if (x <= 0) return 0
      if (x >= 1) return 1
      let t = x
      for (let i = 0; i < 8; i++) {
        const err = bx(t) - x
        if (Math.abs(err) < 1e-5) return by(t)
        const d = dx(t)
        if (Math.abs(d) < 1e-6) break
        t -= err / d
      }
      let lo = 0
      let hi = 1
      t = x
      for (let i = 0; i < 30; i++) {
        const v = bx(t)
        if (Math.abs(v - x) < 1e-5) break
        if (v < x) lo = t; else hi = t
        t = (lo + hi) / 2
      }
      return by(t)
    }
  }

  function buildMenu (root, items, { sub = false } = {}) {
    root.replaceChildren()
    root.classList.toggle('is-sub', sub)
    for (const item of items) {
      const b = el('button', 'menu-item')
      b.type = 'button'
      b.setAttribute('role', 'menuitem')
      b.tabIndex = -1
      b.dataset.action = item.id
      b.dataset.key = item.key
      const key = el('span', 'menu-key', item.submenu ? '›' : item.key)
      key.setAttribute('aria-hidden', 'true')
      b.append(icon(item.icon, 'menu-icon'), el('span', 'menu-label', item.label), key)
      if (item.submenu) {
        b.setAttribute('aria-haspopup', 'menu')
        b.setAttribute('aria-expanded', 'false')
        b.setAttribute('aria-keyshortcuts', item.key)
        b.addEventListener('click', () => openSub(b, item.submenu))
      } else {
        b.setAttribute('aria-keyshortcuts', item.key)
        b.addEventListener('click', () => choose(item.id))
      }
      root.append(b)
    }
  }

  const itemsOf = (root) => [...root.querySelectorAll('.menu-item')]

  // Grow from the corner nearest the trigger: 0.96 → 1 and fading in. A
  // frame that a close has overtaken (seq) paints nothing.
  function grow (root, origin, seq = menuSeq) {
    root.style.transformOrigin = origin
    const live = () => seq === menuSeq
    if (reducedMotion() || !Motion) {
      root.style.opacity = '0'
      return tween(FADE_MS, (t) => { if (live()) root.style.opacity = t >= 1 ? '' : String(t) })
    }
    root.style.opacity = '0'
    root.style.transform = 'scale(0.96)'
    return tween(MENU_MS, (t) => {
      if (!live()) return
      const e = menuIn(t)
      root.style.opacity = t >= 1 ? '' : String(Math.min(1, e))
      root.style.transform = t >= 1 ? '' : `scale(${(0.96 + 0.04 * e).toFixed(4)})`
    })
  }

  // Out: the menu leaves the hit area and the accessibility tree at once
  // (inert), then fades, 1 → 0.98 and to nothing, before it is hidden.
  function shrink (root, seq) {
    root.inert = true
    const reduce = reducedMotion() || !Motion
    const from = Number(root.style.opacity === '' ? 1 : root.style.opacity)
    return tween(reduce ? Math.round(MENU_OUT_MS * 0.8) : MENU_OUT_MS, (t) => {
      if (seq !== menuSeq) return
      const e = menuOut(t)
      root.style.opacity = String(from * (1 - e))
      if (!reduce) root.style.transform = `scale(${(1 - 0.02 * e).toFixed(4)})`
    })
  }

  // The island's window stops at 440px (island-window.js MAX_HEIGHT): a
  // menu that would hang past it below the "+" is clipped. Then it opens
  // upward, over the thread, as it does on the bottom edge.
  const WINDOW_MAX = 440
  function placeMenu () {
    const ir = island.getBoundingClientRect()
    const tr = trigger.getBoundingClientRect()
    const below = tr.bottom + 6 + menuEl.offsetHeight + 8
    const up = island.dataset.edge === 'bottom' || below > WINDOW_MAX
    menuEl.style.left = `${Math.round(tr.left - ir.left)}px`
    if (up) {
      menuEl.style.top = ''
      menuEl.style.bottom = `${Math.round(ir.bottom - tr.top + 6)}px`
    } else {
      menuEl.style.bottom = ''
      menuEl.style.top = `${Math.round(tr.bottom - ir.top + 6)}px`
    }
    return up ? 'bottom left' : 'top left'
  }

  function openMenu ({ focusFirst = true } = {}) {
    // Open, and not on its way out: nothing to do.
    if ((!menuEl.hidden && !menuEl.inert) || !layout.composing) return
    const seq = ++menuSeq
    buildMenu(menuEl, MENU)
    menuEl.inert = false
    menuEl.hidden = false
    trigger.setAttribute('aria-expanded', 'true')
    typed = ''
    grow(menuEl, placeMenu(), seq)
    if (focusFirst) itemsOf(menuEl)[0]?.focus()
    reportHeight()
  }

  function closeSub () {
    if (!subEl) return
    // The submenu fades out on its own and is then removed; it is out of
    // the hit area and the accessibility tree from the first frame.
    const gone = subEl
    subEl = null
    gone.inert = true
    shrink(gone, menuSeq).then(() => gone.remove())
    for (const b of itemsOf(menuEl)) if (b.hasAttribute('aria-expanded')) b.setAttribute('aria-expanded', 'false')
  }

  function closeMenu ({ refocus = true } = {}) {
    if (menuEl.hidden || menuEl.inert) return
    const seq = ++menuSeq
    closeSub()
    menuEl.inert = true
    trigger.setAttribute('aria-expanded', 'false')
    if (refocus) trigger.focus()
    reportHitRects()
    shrink(menuEl, seq).then(() => {
      if (seq !== menuSeq) return
      menuEl.hidden = true
      menuEl.inert = false
      menuEl.style.transform = ''
      menuEl.style.opacity = ''
      reportHeight()
    })
  }

  function openSub (owner, items) {
    if (subEl) return itemsOf(subEl)[0]?.focus()
    subEl = el('div', 'menu')
    subEl.setAttribute('role', 'menu')
    subEl.setAttribute('aria-label', owner.querySelector('.menu-label').textContent)
    subEl.dataset.noDrag = ''
    buildMenu(subEl, items, { sub: true })
    island.append(subEl)
    owner.setAttribute('aria-expanded', 'true')
    const up = island.dataset.edge === 'bottom'
    const ir = island.getBoundingClientRect()
    const or = owner.getBoundingClientRect()
    const mr = menuEl.getBoundingClientRect()
    subEl.style.left = `${Math.round(mr.right - ir.left - 4)}px`
    // Level with its row, kept inside the window's 440px.
    const top = Math.min(or.top - 7, WINDOW_MAX - 8 - subEl.offsetHeight)
    subEl.style.top = `${Math.round(Math.max(0, top) - ir.top)}px`
    grow(subEl, up ? 'bottom left' : 'top left', menuSeq)
    itemsOf(subEl)[0]?.focus()
    reportHeight()
  }

  async function choose (id) {
    if (menuBusy) return
    menuBusy = true
    closeMenu({ refocus: false })
    try {
      await api.action(id)
    } finally {
      menuBusy = false
      if (layout.composing) composeEls.input.focus()
    }
  }

  trigger.addEventListener('click', (event) => {
    event.preventDefault()
    if (menuEl.hidden || menuEl.inert) openMenu({ focusFirst: event.detail === 0 })
    else closeMenu()
  })
  trigger.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      openMenu()
    }
  })

  // Keys inside the menus: arrows move, → opens the submenu, ← or Esc goes
  // back, Enter or Space picks, a row's letter picks it, Tab leaves.
  function onMenuKey (event) {
    const root = event.target.closest('.menu')
    if (!root) return
    const items = itemsOf(root)
    const i = items.indexOf(document.activeElement)
    const isSub = root !== menuEl
    const move = (to) => { event.preventDefault(); items[(to + items.length) % items.length]?.focus() }
    if (event.key === 'ArrowDown') return move(i + 1)
    if (event.key === 'ArrowUp') return move(i - 1)
    if (event.key === 'Home') return move(0)
    if (event.key === 'End') return move(items.length - 1)
    if (event.key === 'ArrowRight' && !isSub && items[i]?.hasAttribute('aria-haspopup')) { event.preventDefault(); return items[i].click() }
    if ((event.key === 'ArrowLeft' || event.key === 'Escape') && isSub) {
      event.preventDefault()
      event.stopPropagation()
      const owner = itemsOf(menuEl).find((b) => b.hasAttribute('aria-haspopup'))
      closeSub()
      return owner?.focus()
    }
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); return closeMenu() }
    if (event.key === 'Tab') return closeMenu({ refocus: false })
    if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); return items[i]?.click() }
    if (event.key.length === 1 && !event.metaKey && !event.ctrlKey && !event.altKey) {
      const now = performance.now()
      const fresh = now - typedAt > 600
      typedAt = now
      // A row's own letter (shown on it) picks it — on a first key only, so
      // a word being typed ahead never fires one by accident.
      const hit = fresh && event.key !== ' ' ? items.find((b) => b.dataset.key === event.key.toUpperCase()) : null
      if (hit) { event.preventDefault(); typed = ''; hit.focus(); return hit.click() }
      // Otherwise type-ahead: move to the next row whose label starts with
      // what has been typed.
      typed = (fresh ? '' : typed) + event.key.toLowerCase()
      const label = (b) => (b.querySelector('.menu-label')?.textContent || '').toLowerCase()
      const order = [...items.slice(i + 1), ...items.slice(0, i + 1)]
      const next = order.find((b) => label(b).startsWith(typed)) || (typed.length > 1 ? null : order.find((b) => label(b).startsWith(event.key.toLowerCase())))
      if (next) { event.preventDefault(); next.focus() }
    }
  }
  island.addEventListener('keydown', onMenuKey, true)
  // A click anywhere else closes it.
  document.addEventListener('pointerdown', (event) => {
    if (menuEl.hidden || menuEl.inert || event.target.closest('.menu:not([inert])') || trigger.contains(event.target)) return
    closeMenu({ refocus: false })
  })

  // The web app's chat tokens: a constructed sheet, adopted after island.css
  // (nothing for the CSP to allow).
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

  api.onLayout((next) => {
    if (!next) return
    layout = next
    root.toggleAttribute('data-no-drag', next.draggable === false)
    island.classList.toggle('is-expanded', next.expanded)
    island.classList.toggle('is-composing', next.composing === true)
    // The Tasks list is for this opening: closing the composer folds it.
    if (next.composing !== true && tasksOpen) setTasksOpen(false)
    applyPill(next.pill, next.snapped === true)
    if (!placed && next.pill) {
      // The first place: no motion, just there.
      placed = true
      widthSpring.jump(pillWidth)
    }
    const section = next.expanded ? (next.composing ? compose : card) : null
    // Open again while the content is on its way out: bring it back in.
    // (Only after main closed it: while Esc's own exit runs, main keeps
    // saying "open" until it is asked to close.)
    if (section && (!shellOpen || section !== openSection || (exiting && closedByMain))) openShell(section)
    else if (!section && shellOpen) {
      closedByMain = true
      const gen = shellGen
      ;(contentOut ? Promise.resolve() : exitContent()).then(() => { if (!layout.expanded && gen === shellGen) closeShell() })
    }
    refresh()
    reportHeight()
    // Files dropped on the pill go in once the composer is open.
    if (next.composing === true) stageWaiting()
  })

  api.ready()
})()
