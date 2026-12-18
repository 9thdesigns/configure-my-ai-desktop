'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const reg = require('../src/avatar-motion-registry')

function mockBox (mode = 'cfa') {
  return {
    dataset: { mode },
    ownerDocument: {
      documentElement: { dataset: {} },
      defaultView: null,
    },
  }
}

test('desktop registry exposes all core states, hover plays, and Grok Bot parity motions', () => {
  reg.resetAvatarMotions()
  assert.equal(reg.getAvatarMotion('idle').layer, 'state')
  assert.equal(reg.getAvatarMotion('working').keyframes, 'working-rock')
  assert.equal(reg.getAvatarMotion('enter').durationMs, 420)
  assert.equal(reg.getAvatarMotion('error').durationMs, 2400)
  assert.equal(reg.getAvatarMotion('perk').cooldownMs, 1500)
  assert.ok(reg.listAvatarMotions({ layer: 'motion' }).length >= 10)
})

test('desktop registry resolves aliases, photo lean pointer, and reduced-motion fallbacks', () => {
  reg.resetAvatarMotions()
  assert.equal(reg.resolveAvatarMotion('subagent').scenario, 'delegating')
  assert.equal(reg.resolveAvatarMotion('needs_approval').scenario, 'approval')
  assert.equal(reg.resolveAvatarMotion('enter', { photo: true }).pointer, 'lean')
  assert.equal(reg.resolveAvatarMotion('error', { reducedMotion: true }).effectiveKeyframes, 'avatar-motion-error-reduced')
  assert.equal(reg.resolveAvatarMotion('enter', { reducedMotion: true }).effectiveKeyframes, 'none')
})

test('desktop registry supports additive registration without replacing built-ins', () => {
  reg.resetAvatarMotions()
  assert.throws(() => reg.registerAvatarMotion('enter', { durationMs: 100 }), /already registered/)
  reg.registerAvatarMotion('spotlight', {
    layer: 'motion',
    keyframes: 'avatar-motion-spotlight',
    durationMs: 700,
    loop: false,
    reducedMotion: 'none',
    aliases: ['highlight'],
  })
  assert.equal(reg.resolveAvatarMotion('highlight').scenario, 'spotlight')
  assert.equal(reg.unregisterAvatarMotion('spotlight'), true)
  assert.equal(reg.getAvatarMotion('spotlight'), null)
})

test('scenarioForBot maps desktop island/widget bot states to additive motions', () => {
  assert.equal(reg.scenarioForBot({ delegating: true }), 'delegating')
  assert.equal(reg.scenarioForBot({ streaming: true }), 'streaming')
  assert.equal(reg.scenarioForBot({ send_failed: true }), 'error')
  assert.equal(reg.scenarioForBot({ state: 'waiting' }), 'approval')
  assert.equal(reg.scenarioForBot({ state: 'done' }, 'working'), 'cheer')
  assert.equal(reg.scenarioForBot({ unread_count: 2 }), 'unread')
  assert.equal(reg.scenarioForBot({ state: 'idle' }), null)
})

test('applyAvatarMotion sets data-avatar-motion, enforces cooldowns, and respects reduced motion', () => {
  const box = mockBox('image')
  const first = reg.applyAvatarMotion(box, 'perk', { now: 1000, persist: true, reducedMotion: false })
  assert.equal(first.scenario, 'perk')
  assert.equal(box.dataset.avatarMotion, 'perk')
  assert.equal(reg.applyAvatarMotion(box, 'perk', { now: 1500, persist: true, reducedMotion: false }), null)
  assert.equal(reg.applyAvatarMotion(box, 'perk', { now: 2600, persist: true, reducedMotion: false }).scenario, 'perk')

  reg.applyAvatarMotion(box, 'enter', { reducedMotion: true })
  assert.equal(box.dataset.avatarMotion, undefined)

  reg.applyAvatarMotion(box, 'approval', { reducedMotion: false })
  assert.equal(box.dataset.avatarMotion, 'approval')
  reg.clearAvatarMotion(box, 'approval')
  assert.equal(box.dataset.avatarMotion, undefined)
})
