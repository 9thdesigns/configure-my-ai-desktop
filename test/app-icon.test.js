const test = require('node:test')
const assert = require('node:assert/strict')
const { iconKey, createAppIconController } = require('../src/app-icon')
const { createPrefs } = require('../src/prefs')

// Timers that run at once, so each change settles synchronously-ish.
const now = { setTimeout: (fn) => { Promise.resolve().then(fn); return 1 }, clearTimeout () {} }
const tick = () => new Promise((r) => setTimeout(r, 5))

function store (state) {
  const listeners = new Set()
  return { get: () => state, set (s) { state = s; listeners.forEach((fn) => fn(s)) }, onChange (fn) { listeners.add(fn); return () => listeners.delete(fn) } }
}

const manager = (color, tree = null) => ({ id: 'manager', name: 'Manager', avatar_color: color, avatar: tree ? { tree, key: color, state: 'working' } : null })

test('the icon depends on the face, not on its mood', () => {
  const a = { ...manager('#2563eb', [{ t: 'div' }]) }
  const b = { ...a, avatar: { ...a.avatar, state: 'idle' } }
  assert.equal(iconKey(a), iconKey(b))
  assert.notEqual(iconKey(manager('#2563eb')), iconKey(manager('#7c3aed')))
  assert.equal(iconKey(null), null)
})

test('off by default; on wears the face, a new face redraws, off restores the own icon', async () => {
  const prefs = createPrefs({})
  assert.equal(prefs.get().managerAppIcon, false)
  const s = store({ manager: manager('#2563eb') })
  const calls = []
  const ctl = createAppIconController({
    prefs, store: s, timers: now,
    render: async (m) => `png:${m.avatar_color}`,
    apply: (img) => calls.push(['apply', img]),
    restore: () => calls.push(['restore']),
  })
  await tick()
  assert.deepEqual(calls, [], 'nothing changes while the switch is off')

  assert.deepEqual(ctl.set(true), { enabled: true })
  await tick()
  s.set({ manager: { ...manager('#2563eb'), mood: 'working' } })
  await tick()
  assert.deepEqual(calls, [['apply', 'png:#2563eb']], 'a change of mood does not redraw')

  s.set({ manager: manager('#7c3aed') })
  await tick()
  ctl.set(false)
  await tick()
  assert.deepEqual(calls, [['apply', 'png:#2563eb'], ['apply', 'png:#7c3aed'], ['restore']])
  ctl.stop()
})
