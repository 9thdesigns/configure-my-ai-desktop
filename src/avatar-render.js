// Draws a bot's avatar into a box in the widget windows (the dock, its seats,
// quick chat and the island), the way the web app does: the animated CFA
// face when the feed sends one, a picture when it sends that instead, and
// initials on the avatar colour only when there is neither (or the server is
// an older one that sends no `avatar` at all).
//
// Precedence: avatar.image_url > avatar.tree (the CFA face) > initials. An
// older feed (no `avatar`) keeps the old path: avatar_url, then initials.
//
// The CFA markup arrives already sanitised into a tree by main
// (cfa-avatar.js); it is built here with createElement / setAttribute and
// style.setProperty — never innerHTML, never a style attribute — so the
// windows keep their strict CSP. A box is only rebuilt when the face itself
// changes; a new state (idle → working …) is swapped onto the live nodes, so
// the animation carries on instead of restarting.
//
// Life between the loop's beats (the web's avatar_visibility_controller,
// in small): once watch() runs, a CFA face on screen blinks at organic,
// uneven intervals (55ms shut, 150ms open — the stylesheet's own blink, set
// through data-cfa-blink), now and then twice, and an idle face glances
// aside and back. An uploaded picture breathes on its own phase
// (--avatar-phase; widget-tokens.css). The app icon never calls watch(), so
// its capture is never caught mid-blink.
//
// Performance: animations pause while the window is hidden
// (visibilitychange) and for boxes scrolled out of view
// (IntersectionObserver); with prefers-reduced-motion the face is static.
//
// Loaded by the pages as a plain script (window.CfaAvatar) and by the tests
// with require(): it touches only the document it is given.

;(function (root, factory) {
  const api = factory()
  if (typeof module === 'object' && module.exports) module.exports = api
  else root.CfaAvatar = api
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict'

  const SVG_NS = 'http://www.w3.org/2000/svg'
  const STATE_TOKEN = '{state}'
  const REDUCED_MOTION = '(prefers-reduced-motion: reduce)'

  const initialsOf = (name) => (name || '?').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('') || '?'

  // Dark ink on a light avatar colour, light ink on a dark one.
  function inkFor (hex) {
    const full = hex.length === 4 ? `#${hex[1]}${hex[1]}${hex[2]}${hex[2]}${hex[3]}${hex[3]}` : hex
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(full.slice(i, i + 2), 16))
    return (0.299 * r + 0.587 * g + 0.114 * b) > 160 ? '#231d1b' : '#ffffff'
  }

  // What to draw for a bot, and the key that says when it must be rebuilt.
  // failedUrl: a picture that already failed to load (skip it).
  function plan (bot, failedUrl = null) {
    const avatar = bot && bot.avatar
    if (avatar && typeof avatar === 'object') {
      const color = avatar.color || bot.avatar_color || null
      const shape = avatar.shape || bot.avatar_shape || 'circle'
      const state = avatar.state || 'idle'
      if (avatar.image_url && avatar.image_url !== failedUrl) {
        return { mode: 'image', key: `image|${avatar.image_url}`, url: avatar.image_url, color, shape, state, name: bot.name }
      }
      if (Array.isArray(avatar.tree) && avatar.tree.length) {
        return { mode: 'cfa', key: `cfa|${avatar.key || JSON.stringify(avatar.tree)}`, tree: avatar.tree, color, shape, state, name: bot.name }
      }
      const initials = avatar.initials || initialsOf(bot.name)
      return { mode: 'initials', key: `initials|${initials}|${color}|${shape}`, initials, color, shape, state, name: bot.name }
    }
    // An older server: no `avatar`, the old fields.
    const color = (bot && bot.avatar_color) || null
    const shape = (bot && bot.avatar_shape) || 'circle'
    const url = bot && bot.avatar_url
    if (url && url !== failedUrl) return { mode: 'image', key: `image|${url}`, url, color, shape, state: null, name: bot && bot.name }
    const initials = initialsOf(bot && bot.name)
    return { mode: 'initials', key: `initials|${initials}|${color}|${shape}`, initials, color, shape, state: null, name: bot && bot.name }
  }

  const fill = (value, state) => value.split(STATE_TOKEN).join(state)

  // A stable 0..1 from a string, so a picture always breathes on the same
  // beat and two pictures side by side never move in lockstep.
  function phaseOf (text) {
    let sum = 0
    for (let i = 0; i < text.length; i++) sum = (sum + text.charCodeAt(i)) % 8909
    return (sum % 89) / 89
  }
  const PHOTO_BREATH_S = 8.4

  // The tree → DOM nodes. refs collects the nodes whose attributes or
  // classes carry the state, so it can be swapped later.
  function build (doc, nodes, parent, state, refs) {
    for (const node of nodes) {
      if (typeof node === 'string') {
        parent.append(doc.createTextNode(node))
        continue
      }
      const el = node.ns === 'svg' ? doc.createElementNS(SVG_NS, node.t) : doc.createElement(node.t)
      for (const [name, value] of Object.entries(node.a || {})) {
        if (name === 'xmlns') continue
        if (value.includes(STATE_TOKEN)) {
          if (name === 'class') refs.push({ el, cls: value })
          else refs.push({ el, attr: name, value })
        }
        el.setAttribute(name, fill(value, state))
      }
      // Through the CSSOM, which the CSP allows (a style attribute it would not).
      for (const [prop, value] of Object.entries(node.s || {})) el.style.setProperty(prop, value)
      build(doc, node.c || [], el, state, refs)
      parent.append(el)
    }
  }

  function setState (box, state) {
    const prev = box.dataset.state || ''
    if (!state) {
      delete box.dataset.state
      return
    }
    if (prev === state) return
    box.dataset.state = state
    for (const ref of box._cfaRefs || []) {
      if (ref.attr) {
        ref.el.setAttribute(ref.attr, fill(ref.value, state))
      } else {
        // Swap only the state tokens; any classes the page added stay.
        const before = prev ? fill(ref.cls, prev).split(/\s+/) : []
        const after = fill(ref.cls, state).split(/\s+/)
        for (const t of before) if (t && !after.includes(t)) ref.el.classList.remove(t)
        for (const t of after) if (t) ref.el.classList.add(t)
      }
    }
  }

  // Draws (or updates) the avatar in box. Returns the plan it drew.
  function motionRegistry (box) {
    const win = box && box.ownerDocument && box.ownerDocument.defaultView
    if (win && win.AvatarMotionRegistry) return win.AvatarMotionRegistry
    if (typeof globalThis !== 'undefined' && globalThis.AvatarMotionRegistry) return globalThis.AvatarMotionRegistry
    try { return typeof require === 'function' ? require('./avatar-motion-registry') : null } catch (_) { return null }
  }

  function paint (box, bot) {
    const doc = box.ownerDocument
    const p = plan(bot, box.dataset.failed || null)
    const prevState = box.dataset.state || null
    const entered = box.dataset.key !== p.key
    if (entered) {
      box.dataset.key = p.key
      box.dataset.mode = p.mode
      box.dataset.shape = p.shape
      box._cfaRefs = []
      delete box.dataset.state
      box.replaceChildren()
      if (p.mode === 'cfa') {
        // The face brings its own shape and colour.
        box.style.background = ''
        box.style.color = ''
        box.setAttribute('aria-hidden', 'true')
        build(doc, p.tree, box, p.state, box._cfaRefs)
      } else {
        box.removeAttribute('aria-hidden')
        box.style.background = p.color || ''
        box.style.color = p.color ? inkFor(p.color) : ''
        if (p.mode === 'image') {
          box.style.setProperty('--avatar-phase', '-' + (phaseOf(p.url) * PHOTO_BREATH_S).toFixed(2) + 's')
          const img = doc.createElement('img')
          img.alt = ''
          img.referrerPolicy = 'no-referrer'
          img.draggable = false
          img.decoding = 'async'
          img.onerror = () => {
            // The face (or the initials) instead of a broken picture.
            box.dataset.failed = p.url
            paint(box, bot)
          }
          img.src = p.url
          box.append(img)
        } else {
          box.textContent = p.initials
        }
      }
    }
    setState(box, p.state)
    const reg = motionRegistry(box)
    if (reg) {
      const scenario = reg.scenarioForBot(bot, prevState)
      if (scenario) {
        reg.applyAvatarMotion(box, scenario)
      } else if (entered) {
        reg.applyAvatarMotion(box, 'enter')
      } else if (box.dataset.avatarMotion && reg.getAvatarMotion(box.dataset.avatarMotion)?.loop) {
        reg.clearAvatarMotion(box)
      }
    }
    if (watcher) watcher.observe(box)
    if (p.mode === 'cfa') faces.add(box)
    else faces.delete(box)
    return p
  }

  // ── Blinks and glances ─────────────────────────────────────────────
  const faces = new Set()
  const life = new WeakMap()
  const EYES_SHUT = new Set(['sleeping', 'done', 'blocked'])
  const rand = (lo, hi) => lo + Math.random() * (hi - lo)
  // Mostly 2.5–6s, skewed short, with the odd long stare.
  const nextBlink = () => (Math.random() < 0.12 ? rand(6500, 9500) : rand(1300, 3200) + rand(1200, 2800))
  function blink (face) {
    face.setAttribute('data-cfa-blink', '')
    setTimeout(() => face.removeAttribute('data-cfa-blink'), 70)
  }
  // Thinking and working, varied (the web's avatar_visibility_controller
  // poses, in small): a shuffled repertoire that never repeats a pose back
  // to back — pondering look-up, reading sweep, curious double glance,
  // perk-and-nod, calm breath, a look over the shoulder / a full turn. Each
  // step sets numbers the web stylesheet's THE POSES section transitions on
  // a spring-like ease-out, so nothing snaps; leaving the state eases home.
  const POSING = new Set(['thinking', 'working'])
  const POSE_PROPS = { lean: '--cfa-idle-lean', lift: '--cfa-idle-lift', head: '--cfa-idle-turn', nod: '--cfa-idle-nod', scale: '--cfa-pose-scale', lookY: '--cfa-pose-look-y', glance: '--cfa-glance' }
  const NEUTRAL = { lean: 0, lift: 0, head: 0, nod: 0, scale: 1, lookY: 0, glance: 0 }
  const PERK = () => [
    { set: { lift: 1, scale: 1.04 }, ms: 300, hold: 280 },
    { set: { lift: 0, nod: 0.9, scale: 0.985 }, ms: 240, hold: 220 },
    { set: { nod: 0, lift: 0.45, scale: 1.02 }, ms: 280, hold: 260 },
    { set: { lift: 0, scale: 1 }, ms: 460, hold: 700 }
  ]
  const POSES = [
    { name: 'ponder', w: { thinking: 26, working: 12 }, make: (d) => [{ set: { lean: 1.5 * d, lookY: -1, glance: -0.4 * d, lift: 0.35 }, ms: 760, hold: 2300 }] },
    { name: 'scan', w: { thinking: 22, working: 22 }, make: (d) => [
      { set: { scale: 1.035, lean: 0.35 * d, lookY: 0.5, glance: -1 }, ms: 520, hold: 500 },
      { set: { glance: 1 }, ms: 700, hold: 520 },
      { set: { glance: 0, lookY: 0, scale: 1, lean: 0 }, ms: 560, hold: 650 }] },
    { name: 'peek', w: { thinking: 20, working: 14 }, make: (d) => [
      { set: { glance: d, head: 0.5 * d }, ms: 340, hold: 560 },
      { set: { glance: -0.9 * d, head: -0.4 * d }, ms: 560, hold: 640 },
      { set: { glance: 0, head: 0 }, ms: 640, hold: 450 }] },
    { name: 'perk', w: { thinking: 12, working: 30 }, make: PERK },
    { name: 'breathe', w: { thinking: 14, working: 12 }, make: () => [{ set: {}, ms: 900, hold: 2200, blink: true }] },
    { name: 'shoulder', w: { thinking: 8, working: 0 }, make: () => [{ set: {}, ms: 600, hold: 900, turn: 'half' }] },
    { name: 'spin', w: { thinking: 0, working: 6 }, make: () => [{ set: {}, ms: 600, hold: 1000, turn: 'full' }] }
  ]
  const TURN_MS = { half: 600, full: 720 }
  function stepPose (face, t, now, state) {
    let first = false
    if (!t.pose || t.pose.i >= t.pose.steps.length) {
      const pool = POSES.filter((p) => p.w[state] > 0 && p.name !== t.lastPose)
      let n = Math.random() * pool.reduce((sum, p) => sum + p.w[state], 0)
      const pose = pool.find((p) => (n -= p.w[state]) < 0) || pool[0]
      t.lastPose = pose.name
      t.pose = { name: pose.name, steps: pose.make(Math.random() < 0.5 ? -1 : 1), i: 0 }
      first = true
    }
    const step = t.pose.steps[t.pose.i++]
    const target = first ? Object.assign({}, NEUTRAL, step.set) : step.set
    clearTimeout(t.unpose)
    face.setAttribute('data-cfa-pose', t.pose.name)
    face.style.setProperty('--cfa-pose-ms', step.ms + 'ms')
    for (const [key, value] of Object.entries(target)) face.style.setProperty(POSE_PROPS[key], value.toFixed(2))
    if (step.blink) {
      blink(face)
      if (Math.random() < 0.35) setTimeout(() => blink(face), 230)
    }
    if (step.turn) {
      t.dir = -(t.dir || 1)
      face.style.setProperty('--cfa-turn-dir', String(t.dir))
      face.setAttribute('data-cfa-turn', step.turn)
      setTimeout(() => face.removeAttribute('data-cfa-turn'), TURN_MS[step.turn] + 30)
    }
    t.poseAt = now + step.hold * (state === 'working' ? 0.75 : 1) * rand(0.85, 1.2)
  }
  function endPose (face, t) {
    t.pose = null
    t.poseAt = 0
    for (const name of Object.values(POSE_PROPS)) face.style.removeProperty(name)
    clearTimeout(t.unpose)
    t.unpose = setTimeout(() => { if (!POSING.has(face.getAttribute('data-cfa-state'))) face.removeAttribute('data-cfa-pose') }, 1000)
  }

  let lifeTimer = null
  function startLife (win, doc) {
    if (lifeTimer) return
    lifeTimer = win.setInterval(() => {
      const rootEl = doc.documentElement
      if (rootEl.hasAttribute('data-cfa-paused') || rootEl.dataset.motion === 'reduce') return
      const now = Date.now()
      for (const box of faces) {
        if (!box.isConnected || box.dataset.mode !== 'cfa') { faces.delete(box); continue }
        if (box.hasAttribute('data-offscreen')) continue
        const face = box.querySelector('.cfa-avatar')
        if (!face) continue
        const state = face.getAttribute('data-cfa-state') || 'idle'
        let t = life.get(face)
        if (!t) { t = { blink: now + rand(600, 3500), glance: now + rand(2500, 8000), back: 0, state, poseAt: POSING.has(state) ? now + rand(150, 900) : 0 }; life.set(face, t) }
        if (t.state !== state) {
          t.state = state
          if (POSING.has(state)) t.poseAt = now + 150
          else if (t.pose) endPose(face, t)
        }
        if (POSING.has(state) && t.poseAt && now >= t.poseAt) stepPose(face, t, now, state)
        if (now >= t.blink) {
          if (!EYES_SHUT.has(state)) {
            blink(face)
            if (Math.random() < 0.14) setTimeout(() => blink(face), 230)
          }
          t.blink = now + nextBlink()
        }
        if (POSING.has(state)) continue
        if (t.back && now >= t.back) { face.style.setProperty('--cfa-glance', '0'); t.back = 0 }
        if (now >= t.glance) {
          if (state === 'idle') {
            face.style.setProperty('--cfa-glance', Math.random() < 0.5 ? '-1' : '1')
            t.back = now + rand(900, 1500)
          }
          t.glance = now + rand(6000, 11000)
        }
      }
    }, 120)
  }

  // The avatar stylesheet (main fetched and checked it, avatar-css.js), as a
  // constructed sheet: no <style>, no <link>, nothing for the CSP to allow.
  let sheet = null
  let sheetText = null
  function applyCss (doc, text) {
    if (typeof text !== 'string' || text === sheetText) return false
    const View = doc.defaultView
    if (!View || typeof View.CSSStyleSheet !== 'function' || !('adoptedStyleSheets' in doc)) return false
    try {
      if (!sheet) {
        sheet = new View.CSSStyleSheet()
        doc.adoptedStyleSheets = [...doc.adoptedStyleSheets, sheet]
      }
      sheet.replaceSync(text)
      sheetText = text
      return true
    } catch {
      return false
    }
  }

  function prefersReducedMotion (win) {
    try {
      return Boolean(win && typeof win.matchMedia === 'function' && win.matchMedia(REDUCED_MOTION).matches)
    } catch {
      return false
    }
  }

  // Motion and visibility, once per page: data-motion="reduce" on the root
  // for the static face, data-cfa-paused while the window is hidden, and
  // data-offscreen on boxes out of view. The CSS (widget.css / island.css)
  // does the rest.
  let watcher = null
  function watch (win, doc) {
    const rootEl = doc.documentElement
    const motion = () => { rootEl.dataset.motion = prefersReducedMotion(win) ? 'reduce' : 'full' }
    motion()
    try {
      const mq = win.matchMedia(REDUCED_MOTION)
      if (mq && typeof mq.addEventListener === 'function') mq.addEventListener('change', motion)
    } catch {}
    const visibility = () => rootEl.toggleAttribute('data-cfa-paused', doc.visibilityState === 'hidden')
    visibility()
    doc.addEventListener('visibilitychange', visibility)
    let io = null
    if (typeof win.IntersectionObserver === 'function') {
      io = new win.IntersectionObserver((entries) => {
        for (const entry of entries) {
          // A box that was thrown away (a re-rendered list) stops being watched.
          if (!entry.target.isConnected) io.unobserve(entry.target)
          else entry.target.toggleAttribute('data-offscreen', !entry.isIntersecting)
        }
      })
    }
    startLife(win, doc)
    const seen = new WeakSet()
    watcher = {
      observe (box) {
        if (!io || seen.has(box)) return
        seen.add(box)
        io.observe(box)
      },
    }
    return watcher
  }

  return { plan, paint, setState, applyCss, watch, prefersReducedMotion, inkFor, initialsOf, STATE_TOKEN, REDUCED_MOTION }
})
