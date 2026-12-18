// src/avatar-motion-registry.js
//
// Central, extensible avatar motion and scenario registry for the Configure My AI
// desktop widget, island, and overlay surfaces. Mirrors the shared vocabulary of
// configure-my-ai (web) and configure-my-ai-react-native (mobile).
//
// Keeps every existing CFA core state, desktop working-rock, and photo-breathe
// animation working unchanged while layering Grok Bot parity scenarios via
// data-avatar-motion so new scenarios can be registered without replacing
// existing animations or touching call sites.

;(function (root, factory) {
  const api = factory()
  if (typeof module === 'object' && module.exports) module.exports = api
  else root.AvatarMotionRegistry = api
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict'

  const REDUCED_MOTION = '(prefers-reduced-motion: reduce)'

  const ALIASES = Object.freeze({
    speaking: 'talking',
    send_failed: 'error',
    failed: 'error',
    subagent: 'delegating',
    sub_agent: 'delegating',
    dispatching: 'delegating',
    attention: 'unread',
    ping: 'unread',
    notification: 'unread',
    awaiting_approval: 'approval',
    needs_approval: 'approval',
    complete: 'done',
    success: 'done',
    nod: 'cheer',
    surprised: 'perk',
    tap: 'press',
    leave: 'exit',
  })

  const DEFAULT_MOTIONS = Object.freeze({
    // Existing CFA core states (11)
    idle: Object.freeze({
      name: 'idle', layer: 'state', cfaState: 'idle',
      keyframes: 'avatar-photo-breathe', durationMs: 4200, easing: 'ease-in-out',
      loop: true, reducedMotion: 'still',
      description: 'Calm resting breath, blinks, and idle glances.',
      grokParity: 'idle breathing + randomized blink (sand-12vywve-B)',
    }),
    ack: Object.freeze({
      name: 'ack', layer: 'state', cfaState: 'ack',
      keyframes: 'cfa-ack', durationMs: 460, easing: 'cubic-bezier(0.22, 1.4, 0.36, 1)',
      loop: false, reducedMotion: 'still',
      description: 'Prompt received acknowledgement squash-and-stretch.',
      grokParity: 'submit acknowledgement beat',
    }),
    thinking: Object.freeze({
      name: 'thinking', layer: 'state', cfaState: 'thinking',
      keyframes: 'cfa-think', durationMs: 3000, easing: 'ease-in-out',
      loop: true, reducedMotion: 'still',
      description: 'Cocked head thinking loop with varied pose repertoire.',
      grokParity: 'thinking loop + double-ripple halo (sand-1prvx64-B)',
    }),
    working: Object.freeze({
      name: 'working', layer: 'state', cfaState: 'working',
      keyframes: 'working-rock', durationMs: 650, easing: 'ease-in-out',
      loop: true, reducedMotion: 'still',
      description: 'Active execution beat with working ring.',
      grokParity: 'working beat + orbital ring (sand-1wc8ddo-B)',
    }),
    waiting: Object.freeze({
      name: 'waiting', layer: 'state', cfaState: 'waiting',
      keyframes: 'avatar-photo-breathe', durationMs: 4200, easing: 'ease-in-out',
      loop: true, reducedMotion: 'still',
      description: 'Attentive waiting posture.',
      grokParity: 'waiting attentive pose',
    }),
    blocked: Object.freeze({
      name: 'blocked', layer: 'state', cfaState: 'blocked',
      keyframes: 'cfa-shake', durationMs: 600, easing: 'ease-in-out',
      loop: false, reducedMotion: 'still',
      description: 'Blocked / run failure posture with shake.',
      grokParity: 'confused/blocked wobble (sand-1d3ojud-B)',
    }),
    done: Object.freeze({
      name: 'done', layer: 'state', cfaState: 'done',
      keyframes: 'cfa-done', durationMs: 520, easing: 'cubic-bezier(0.22, 1.3, 0.36, 1)',
      loop: false, reducedMotion: 'still',
      description: 'Completion settle with happy eyes.',
      grokParity: 'completion settle',
    }),
    sleeping: Object.freeze({
      name: 'sleeping', layer: 'state', cfaState: 'sleeping',
      keyframes: null, durationMs: 0, easing: 'ease-in-out',
      loop: false, reducedMotion: 'still',
      description: 'Paused / inactive bot state.',
      grokParity: 'inactive / paused state',
    }),
    listening: Object.freeze({
      name: 'listening', layer: 'state', cfaState: 'listening',
      keyframes: 'avatar-photo-breathe', durationMs: 2800, easing: 'ease-in-out',
      loop: true, reducedMotion: 'still',
      description: 'Voice / dictation listening posture.',
      grokParity: 'voice radial pulse (sand-9wdec0-B)',
    }),
    talking: Object.freeze({
      name: 'talking', layer: 'state', cfaState: 'talking',
      keyframes: 'cfa-depth-nod', durationMs: 1150, easing: 'ease-in-out',
      loop: true, reducedMotion: 'still',
      description: 'Speaking / voice reply cadence.',
      grokParity: 'speaking beat (sand-a3n0u-B)',
    }),
    happy: Object.freeze({
      name: 'happy', layer: 'state', cfaState: 'happy',
      keyframes: 'avatar-photo-breathe', durationMs: 4200, easing: 'ease-in-out',
      loop: true, reducedMotion: 'still',
      description: 'Cheerful resting expression.',
      grokParity: 'happy expression',
    }),

    // Existing hover plays (4)
    hop: Object.freeze({ name: 'hop', layer: 'play', cfaState: null, keyframes: 'cfa-play-hop', durationMs: 780, easing: 'linear', loop: false, reducedMotion: 'none', description: 'Hover hop.', grokParity: 'hover play' }),
    wiggle: Object.freeze({ name: 'wiggle', layer: 'play', cfaState: null, keyframes: 'cfa-play-wiggle', durationMs: 720, easing: 'linear', loop: false, reducedMotion: 'none', description: 'Hover wiggle.', grokParity: 'hover play' }),
    peek: Object.freeze({ name: 'peek', layer: 'play', cfaState: null, keyframes: 'cfa-play-peek', durationMs: 640, easing: 'linear', loop: false, reducedMotion: 'none', description: 'Hover peek.', grokParity: 'hover play' }),
    spin: Object.freeze({ name: 'spin', layer: 'play', cfaState: null, keyframes: 'cfa-play-spin', durationMs: 900, easing: 'linear', loop: false, reducedMotion: 'none', description: 'Click/hover spin.', grokParity: 'hover play' }),

    // Additive Grok Bot parity motions (10)
    enter: Object.freeze({
      name: 'enter', layer: 'motion', cfaState: 'idle',
      keyframes: 'avatar-motion-enter', durationMs: 420, easing: 'ease-in-out',
      loop: false, reducedMotion: 'none',
      description: 'Playful -7deg -> +2deg -> 0deg settle when an avatar seat enters.',
      grokParity: 'data-avatar-motion=enter (sand-79stbl-B, 420ms ease-in-out backwards)',
    }),
    error: Object.freeze({
      name: 'error', layer: 'motion', cfaState: 'blocked',
      keyframes: 'avatar-motion-error', durationMs: 2400, easing: 'ease-in-out',
      loop: false, reducedMotion: 'avatar-motion-error-reduced',
      description: 'Damped head-shake + temporary dim on send or run failure.',
      grokParity: 'data-avatar-motion=error (sand-139vul-B / sand-1renimv-B, 2.4s)',
    }),
    streaming: Object.freeze({
      name: 'streaming', layer: 'motion', cfaState: 'working',
      keyframes: 'avatar-motion-streaming', durationMs: 1350, easing: 'ease-in-out',
      loop: true, reducedMotion: 'static-halo',
      description: 'Double-ripple cadence while tokens stream into the island/widget.',
      grokParity: 'double-ripple streaming halo (sand-1prvx64-B)',
    }),
    delegating: Object.freeze({
      name: 'delegating', layer: 'motion', cfaState: 'working',
      keyframes: 'avatar-motion-delegating', durationMs: 1800, easing: 'ease-in-out',
      loop: true, reducedMotion: 'static-ring',
      description: 'Manager or Orchestrator delegating work to parallel sub-agents.',
      grokParity: 'expanding dispatch ring + orbital pulse (sand-mj95pu-B)',
    }),
    approval: Object.freeze({
      name: 'approval', layer: 'motion', cfaState: 'waiting',
      keyframes: 'avatar-motion-approval', durationMs: 2200, easing: 'ease-in-out',
      loop: true, reducedMotion: 'static-ring',
      description: 'Gentle attention wiggle + 3px ring pulse for pending approvals.',
      grokParity: 'approval ring pulse + gentle nudge (sand-zzcn73-B + sand-139vul-B)',
    }),
    unread: Object.freeze({
      name: 'unread', layer: 'motion', cfaState: 'idle',
      keyframes: 'avatar-motion-unread', durationMs: 2600, easing: 'ease-in-out',
      loop: true, reducedMotion: 'static-ring',
      description: 'Subtle heartbeat + expanding ping ring for unread replies.',
      grokParity: 'unread ping ring + heartbeat (sand-mj95pu-B + sand-a3n0u-B)',
    }),
    cheer: Object.freeze({
      name: 'cheer', layer: 'motion', cfaState: 'done',
      keyframes: 'avatar-motion-cheer', durationMs: 600, easing: 'cubic-bezier(0.22, 1.4, 0.36, 1)',
      loop: false, reducedMotion: 'none',
      description: 'Celebratory nod and bounce when a run finishes.',
      grokParity: 'watchCheer happy expression + nod poke (LHe, 600ms)',
    }),
    perk: Object.freeze({
      name: 'perk', layer: 'motion', cfaState: null,
      keyframes: 'avatar-motion-perk', durationMs: 600, easing: 'cubic-bezier(0.22, 1.3, 0.36, 1)',
      loop: false, cooldownMs: 1500, reducedMotion: 'none',
      description: 'Alert perk-up when hovering/focusing the island or widget composer.',
      grokParity: 'composer pointerenter perk (LHe, 600ms, 1500ms cooldown)',
    }),
    press: Object.freeze({
      name: 'press', layer: 'motion', cfaState: null,
      keyframes: 'avatar-motion-press', durationMs: 220, easing: 'ease-out',
      loop: false, reducedMotion: 'none',
      description: 'Tactile squash on seat click/press.',
      grokParity: 'tactile squash (sand-twfdbq-B)',
    }),
    exit: Object.freeze({
      name: 'exit', layer: 'motion', cfaState: null,
      keyframes: 'avatar-motion-exit', durationMs: 200, easing: 'ease-in',
      loop: false, reducedMotion: 'opacity-only',
      description: 'Scale-down and fade-out when a seat leaves.',
      grokParity: 'exit scale fade (sand-1uvc5f5-B)',
    }),

    // Interactive pointer modes (2)
    lean: Object.freeze({
      name: 'lean', layer: 'pointer', cfaState: null,
      keyframes: null, durationMs: 140, easing: 'exponential',
      loop: true, reducedMotion: 'none',
      description: 'Smooth pointer lean (max 1.5px shift + 6deg tilt, 2s auto-return) for photo avatars.',
      grokParity: 'pointer kind=lean (WHe)',
    }),
    gaze: Object.freeze({
      name: 'gaze', layer: 'pointer', cfaState: null,
      keyframes: null, durationMs: 140, easing: 'ease-out',
      loop: true, reducedMotion: 'none',
      description: 'Expressive eye gaze tracking.',
      grokParity: 'pointer kind=eyes (LHe)',
    }),
  })

  const customMotions = new Map()
  const customAliases = new Map()
  const timers = new WeakMap()
  const cooldowns = new WeakMap()

  function canonicalAvatarMotion (scenario) {
    const key = String(scenario || '').trim().toLowerCase()
    if (!key) return null
    return customAliases.get(key) || ALIASES[key] || key
  }

  function getAvatarMotion (scenario) {
    const key = canonicalAvatarMotion(scenario)
    if (!key) return null
    return customMotions.get(key) || DEFAULT_MOTIONS[key] || null
  }

  function listAvatarMotions (filter) {
    const merged = Object.assign({}, DEFAULT_MOTIONS)
    for (const [k, v] of customMotions.entries()) merged[k] = v
    const list = Object.values(merged)
    if (filter && filter.layer) return list.filter((m) => m.layer === filter.layer)
    return list
  }

  function registerAvatarMotion (scenario, definition) {
    const key = String(scenario || '').trim().toLowerCase()
    if (!key) throw new Error('Avatar motion scenario name must be non-empty')
    const def = definition || {}
    const existing = customMotions.get(key) || DEFAULT_MOTIONS[key]
    if (existing && !def.override) {
      throw new Error('Avatar motion "' + key + '" is already registered (pass override: true to replace)')
    }
    const aliases = Array.isArray(def.aliases) ? def.aliases : []
    const copy = Object.assign({}, existing || {}, def, {
      name: key,
      layer: def.layer || (existing && existing.layer) || 'motion',
    })
    delete copy.override
    delete copy.aliases
    const frozen = Object.freeze(copy)
    customMotions.set(key, frozen)
    for (const a of aliases) {
      const ak = String(a || '').trim().toLowerCase()
      if (ak) customAliases.set(ak, key)
    }
    return frozen
  }

  function unregisterAvatarMotion (scenario) {
    const key = String(scenario || '').trim().toLowerCase()
    for (const [a, target] of customAliases.entries()) {
      if (target === key) customAliases.delete(a)
    }
    return customMotions.delete(key)
  }

  function resetAvatarMotions () {
    customMotions.clear()
    customAliases.clear()
  }

  function resolveAvatarMotion (scenario, context) {
    const ctx = context || {}
    const def = getAvatarMotion(scenario) || DEFAULT_MOTIONS.idle
    const photo = Boolean(ctx.photo)
    const reducedMotion = Boolean(ctx.reducedMotion)
    const pointer = def.layer === 'pointer' ? def.name : (photo ? 'lean' : 'gaze')
    return Object.assign({}, def, {
      scenario: def.name,
      motion: def.layer === 'motion' ? def.name : null,
      play: def.layer === 'play' ? def.name : null,
      pointer,
      effectiveKeyframes: reducedMotion ? def.reducedMotion : def.keyframes,
    })
  }

  // Derive the additive motion scenario for a desktop feed bot object.
  function scenarioForBot (bot, prevState) {
    if (!bot || typeof bot !== 'object') return null
    if (bot.motion) {
      const resolved = getAvatarMotion(bot.motion)
      if (resolved && resolved.layer === 'motion') return resolved.name
    }
    if (bot.delegating || bot.subagents_active || bot.state === 'delegating') return 'delegating'
    if (bot.streaming || bot.state === 'streaming') return 'streaming'
    if (bot.error || bot.send_failed) return 'error'
    if (bot.needs_approval || bot.state === 'waiting') return 'approval'
    if ((prevState === 'working' || prevState === 'thinking') && (bot.state === 'done' || bot.state === 'idle')) {
      return 'cheer'
    }
    if (bot.unread_count > 0 || bot.attention === true) return 'unread'
    return null
  }

  function isReduced (box, opts) {
    if (opts && typeof opts.reducedMotion === 'boolean') return opts.reducedMotion
    const doc = box && box.ownerDocument
    if (doc && doc.documentElement && doc.documentElement.dataset && doc.documentElement.dataset.motion === 'reduce') {
      return true
    }
    const win = doc && doc.defaultView
    return Boolean(win && typeof win.matchMedia === 'function' && win.matchMedia(REDUCED_MOTION).matches)
  }

  function clearAvatarMotion (box, expectedScenario) {
    if (!box || !box.dataset) return
    if (expectedScenario && box.dataset.avatarMotion !== expectedScenario) return
    const prev = timers.get(box)
    if (prev) {
      clearTimeout(prev)
      timers.delete(box)
    }
    delete box.dataset.avatarMotion
  }

  function applyAvatarMotion (box, scenario, options) {
    if (!box || !box.dataset) return null
    const opts = options || {}
    const reduced = isReduced(box, opts)
    const photo = typeof opts.photo === 'boolean' ? opts.photo : box.dataset.mode === 'image'
    const resolved = resolveAvatarMotion(scenario, { photo, reducedMotion: reduced })

    if (resolved.cooldownMs && !opts.force) {
      const now = typeof opts.now === 'number' ? opts.now : Date.now()
      let map = cooldowns.get(box)
      if (!map) {
        map = new Map()
        cooldowns.set(box, map)
      }
      const last = map.has(resolved.scenario) ? map.get(resolved.scenario) : -Infinity
      if (now - last < resolved.cooldownMs) return null
      map.set(resolved.scenario, now)
    }

    if (resolved.layer !== 'motion') return resolved

    const prev = timers.get(box)
    if (prev) {
      clearTimeout(prev)
      timers.delete(box)
    }

    if (reduced && resolved.reducedMotion === 'none') {
      delete box.dataset.avatarMotion
      return resolved
    }

    box.dataset.avatarMotion = resolved.motion
    if (!resolved.loop && !opts.persist && resolved.durationMs > 0) {
      const timer = setTimeout(() => {
        if (box.dataset.avatarMotion === resolved.motion) delete box.dataset.avatarMotion
        timers.delete(box)
      }, resolved.durationMs + 20)
      timers.set(box, timer)
    }
    return resolved
  }

  return {
    ALIASES,
    DEFAULT_MOTIONS,
    canonicalAvatarMotion,
    getAvatarMotion,
    listAvatarMotions,
    registerAvatarMotion,
    unregisterAvatarMotion,
    resetAvatarMotions,
    resolveAvatarMotion,
    scenarioForBot,
    applyAvatarMotion,
    clearAvatarMotion,
  }
})
