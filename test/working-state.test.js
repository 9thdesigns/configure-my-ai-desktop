// The turn in flight (`working`: { steps: [{ label, state }], model }) on the
// widget conversation: validated in main (widget-chat.js), shaped for the
// renderers (chat-format.js), handed to the island (island-composer.js).
// Absent (an older server) changes nothing.

const test = require('node:test')
const assert = require('node:assert/strict')
const C = require('../src/widget-chat')
const F = require('../src/chat-format')
const I = require('../src/island-composer')

const BASE = { bot_id: 'manager', messages: [{ id: '1', role: 'user', body: 'Plan my week', created_at: '2026-12-08T10:00:00Z' }] }
const WORKING = { steps: [{ label: 'Read the brief', state: 'done' }, { label: 'Check the calendar', state: 'active' }, { label: 'Draft the plan', state: 'pending' }], model: 'Model One' }

test('main: working kept in order, as text; absent, null or junk is no working at all', () => {
  assert.deepEqual(C.conversationFrom({ ...BASE, working: WORKING }, 'manager').working, WORKING)
  for (const working of [undefined, null, 'busy', 7, [], {}, { steps: 'x' }, { steps: [null, 4, { label: '' }] }]) {
    assert.equal('working' in C.conversationFrom({ ...BASE, working }, 'manager'), false, JSON.stringify(working))
  }
  // A model alone, or steps alone, is still something to show.
  assert.deepEqual(C.conversationFrom({ ...BASE, working: { model: 'M' } }, 'manager').working, { steps: [], model: 'M' })
  assert.deepEqual(C.conversationFrom({ ...BASE, working: { steps: [{ label: 'a' }] } }, 'manager').working, { steps: [{ label: 'a', state: 'pending' }], model: null })
})

test('main: states the server may word differently map on; unknown ones are steps not yet started', () => {
  const states = ['done', 'Completed', 'finished', 'running', 'in_progress', 'ACTIVE', 'queued', 'exploded', null, 3]
  const w = C.conversationFrom({ ...BASE, working: { steps: states.map((state, i) => ({ label: `s${i}`, state })) } }, 'manager').working
  // Only the newest 8 are kept.
  assert.deepEqual(w.steps.map((s) => s.state), ['done', 'active', 'active', 'active', 'pending', 'pending', 'pending', 'pending'])
  assert.deepEqual(w.steps.map((s) => s.label), ['s2', 's3', 's4', 's5', 's6', 's7', 's8', 's9'])
})

test('main: labels and the model are one line of text, capped; markup stays text', () => {
  const hostile = '<img src=x onerror=alert(1)>\n <b>bold</b>'
  const w = C.conversationFrom({ ...BASE, working: { steps: [{ label: hostile, state: 'done' }, { label: 'x'.repeat(500), state: 'active' }], model: 'm'.repeat(500) } }, 'manager').working
  assert.equal(w.steps[0].label, '<img src=x onerror=alert(1)> <b>bold</b>')
  assert.equal(w.steps[1].label.length, 80)
  assert.ok(w.steps[1].label.endsWith('…'))
  assert.equal(w.model.length, 60)
})

test('main: the popover gets working when there is one, and no key when not', () => {
  const state = { manager: null, seats: [] }
  const convo = C.conversationFrom({ ...BASE, working: WORKING }, 'manager')
  assert.deepEqual(C.popoverConversation('manager', convo, state).working, WORKING)
  assert.equal('working' in C.popoverConversation('manager', C.conversationFrom(BASE, 'manager'), state), false)
  assert.equal('working' in C.popoverConversation('manager', null, state), false)
})

test('renderers: working brings the typing bubble, then the steps, then any "Working on …" line', () => {
  const messages = [{ id: 'a', role: 'user', body: 'Plan my week', created_at: new Date().toISOString() }]
  const kinds = (items) => items.filter((i) => i.kind !== 'message' && i.kind !== 'separator').map((i) => i.kind === 'status' ? i.text : i.kind)
  const runningWork = [{ id: '1', title: 'Q3 report' }]
  assert.deepEqual(kinds(F.threadItems(messages, { working: WORKING, runningWork })), ['Delivered', 'typing', 'steps', 'Working on Q3 report'])
  const steps = F.threadItems(messages, { working: WORKING }).find((i) => i.kind === 'steps')
  assert.deepEqual([steps.key, steps.steps, steps.model], ['steps', WORKING.steps, 'Model One'])
  // Without it: exactly today's items, with or without the dots.
  for (const options of [{}, { typing: true }, { runningWork }, { typing: true, runningWork }]) {
    assert.deepEqual(F.threadItems(messages, { ...options, working: null }), F.threadItems(messages, options))
    assert.deepEqual(F.threadItems(messages, { ...options, working: {} }), F.threadItems(messages, options))
  }
})

test('renderers: workingView caps again and keeps only known states', () => {
  const many = Array.from({ length: 20 }, (_, i) => ({ label: `step ${i}\n<script>`, state: i % 2 ? 'active' : 'weird' }))
  const v = F.workingView({ steps: many, model: 'x'.repeat(200) })
  assert.equal(v.steps.length, F.MAX_STEPS)
  assert.equal(v.steps[0].label, 'step 12 <script>')
  assert.deepEqual([...new Set(v.steps.map((s) => s.state))].sort(), ['active', 'pending'])
  assert.equal(v.model.length, F.MAX_MODEL)
  assert.equal(F.workingView({ steps: [{ label: 'y'.repeat(300) }] }).steps[0].label.length, F.MAX_STEP_LABEL)
  assert.equal(F.workingView(null), null)
  assert.equal(F.workingView({ steps: [], model: '  ' }), null)
  assert.equal(F.stepLabel({ label: 'Draft', state: 'active' }), 'Draft, in progress')
})

test('island: the composer view carries working when the conversation has it, and no key when not', () => {
  const sent = { id: null, body: 'Plan my week' }
  assert.deepEqual(I.composerView({ conversation: { ...BASE, working: WORKING }, sent, awaiting: true }).working, WORKING)
  assert.equal('working' in I.composerView({ conversation: BASE, sent, awaiting: true }), false)
  assert.equal('working' in I.composerView({ conversation: null }), false)
})
