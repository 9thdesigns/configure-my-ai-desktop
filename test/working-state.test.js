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
  assert.deepEqual(C.conversationFrom({ ...BASE, working: WORKING }, 'manager').working, { label: null, ...WORKING })
  for (const working of [undefined, null, 'busy', 7, [], {}, { steps: 'x' }, { steps: [null, 4, { label: '' }] }]) {
    assert.equal('working' in C.conversationFrom({ ...BASE, working }, 'manager'), false, JSON.stringify(working))
  }
  // A model alone, or steps alone, is still something to show.
  assert.deepEqual(C.conversationFrom({ ...BASE, working: { model: 'M' } }, 'manager').working, { label: null, steps: [], model: 'M' })
  assert.deepEqual(C.conversationFrom({ ...BASE, working: { steps: [{ label: 'a' }] } }, 'manager').working, { label: null, steps: [{ label: 'a', state: 'done' }], model: null })
})

test('main: the server\'s contract — the live line, started_at dropped, the steps, the model', () => {
  const manager = { label: 'Searching the web', started_at: '2026-12-08T17:02:11Z', model: 'Model One', steps: [{ label: 'Reading your files', state: 'done' }, { label: 'Searching the web', state: 'active' }] }
  assert.deepEqual(C.conversationFrom({ ...BASE, working: manager }, 'manager').working, { label: 'Searching the web', steps: manager.steps, model: 'Model One' })
  const bot = { label: 'Thinking', started_at: '2026-12-08T17:02:11Z', model: 'Model One', steps: [] }
  assert.deepEqual(C.conversationFrom({ ...BASE, working: bot }, 'manager').working, { label: 'Thinking', steps: [], model: 'Model One' })
  assert.deepEqual(C.conversationFrom({ ...BASE, working: { label: 'Thinking', model: null, steps: [] } }, 'manager').working, { label: 'Thinking', steps: [], model: null })
})

test('main: states the server may word differently map on; unknown ones are steps done', () => {
  const states = ['done', 'Completed', 'finished', 'running', 'in_progress', 'ACTIVE', 'queued', 'exploded', null, 3]
  const w = C.conversationFrom({ ...BASE, working: { steps: states.map((state, i) => ({ label: `s${i}`, state })) } }, 'manager').working
  // Only the newest 8 are kept.
  assert.deepEqual(w.steps.map((s) => s.state), ['done', 'active', 'active', 'active', 'pending', 'done', 'done', 'done'])
  assert.deepEqual(w.steps.map((s) => s.label), ['s2', 's3', 's4', 's5', 's6', 's7', 's8', 's9'])
})

test('main: labels and the model are one line of text, capped; markup stays text', () => {
  const hostile = '<img src=x onerror=alert(1)>\n <b>bold</b>'
  const w = C.conversationFrom({ ...BASE, working: { steps: [{ label: hostile, state: 'done' }, { label: 'x'.repeat(500), state: 'active' }], model: 'm'.repeat(500) } }, 'manager').working
  assert.equal(w.steps[0].label, '<img src=x onerror=alert(1)> <b>bold</b>')
  assert.equal(w.steps[1].label.length, 120)
  assert.ok(w.steps[1].label.endsWith('…'))
  assert.equal(w.model.length, 60)
})

test('main: the popover gets working when there is one, and no key when not', () => {
  const state = { manager: null, seats: [] }
  const convo = C.conversationFrom({ ...BASE, working: WORKING }, 'manager')
  assert.deepEqual(C.popoverConversation('manager', convo, state).working, { label: null, ...WORKING })
  assert.equal('working' in C.popoverConversation('manager', C.conversationFrom(BASE, 'manager'), state), false)
  assert.equal('working' in C.popoverConversation('manager', null, state), false)
})

test('renderers: working brings the working row, then the typing bubble under it, then any "Working on …" line', () => {
  const messages = [{ id: 'a', role: 'user', body: 'Plan my week', created_at: new Date().toISOString() }]
  const kinds = (items) => items.filter((i) => i.kind !== 'message' && i.kind !== 'separator').map((i) => i.kind === 'status' ? i.text : i.kind)
  const runningWork = [{ id: '1', title: 'Q3 report' }]
  assert.deepEqual(kinds(F.threadItems(messages, { working: WORKING, runningWork })), ['Delivered', 'steps', 'typing', 'Working on Q3 report'])
  const steps = F.threadItems(messages, { working: WORKING }).find((i) => i.kind === 'steps')
  assert.deepEqual([steps.key, steps.line, steps.steps, steps.model], ['steps', 'Check the calendar', WORKING.steps, 'Model One'], 'ONE line: the step in progress')
  // Without it: the dots (when they show) still come with the row, "Thinking".
  for (const options of [{}, { typing: true }, { runningWork }, { typing: true, runningWork }]) {
    assert.deepEqual(F.threadItems(messages, { ...options, working: null }), F.threadItems(messages, options))
    assert.deepEqual(F.threadItems(messages, { ...options, working: {} }), F.threadItems(messages, options))
  }
  const row = F.threadItems(messages, { typing: true }).find((i) => i.kind === 'steps')
  assert.deepEqual([row.line, row.steps, row.model], ['Thinking', [], null])
  assert.equal(F.threadItems(messages, {}).some((i) => i.kind === 'steps'), false, 'nothing in flight: no row')
})

test('renderers: the working line is the current step only — the newest in progress, else the latest done, else "Thinking"; 60 characters at most', () => {
  assert.equal(F.workingLine(null), 'Thinking')
  assert.equal(F.workingLine(F.workingView({ label: 'Thinking', steps: [] })), 'Thinking')
  assert.equal(F.workingLine(F.workingView({ label: 'Searching the web', steps: [{ label: 'Reading a file', state: 'done' }] })), 'Searching the web')
  assert.equal(F.workingLine(F.workingView({ steps: [{ label: 'Reading a file', state: 'done' }, { label: 'Drafting the file', state: 'pending' }] })), 'Reading a file')
  assert.equal(F.workingLine(F.workingView({ steps: [{ label: 'A', state: 'active' }, { label: 'B', state: 'active' }] })), 'B')
  const long = F.workingLine(F.workingView({ steps: [{ label: 'x'.repeat(100), state: 'active' }] }))
  assert.equal(long.length, F.MAX_LINE)
  assert.ok(long.endsWith('…'))
})

test('renderers: the elapsed clock shows after 10s, tabular seconds then minutes', () => {
  assert.equal(F.elapsedLabel(0), '')
  assert.equal(F.elapsedLabel(9999), '')
  assert.equal(F.elapsedLabel(10000), '10s')
  assert.equal(F.elapsedLabel(65000), '1m 05s')
  assert.equal(F.elapsedLabel(NaN), '')
})

test('renderers: workingView caps again and keeps only known states', () => {
  const many = Array.from({ length: 20 }, (_, i) => ({ label: `step ${i}\n<script>`, state: i % 2 ? 'active' : 'weird' }))
  const v = F.workingView({ steps: many, model: 'x'.repeat(200) })
  assert.equal(v.steps.length, F.MAX_STEPS)
  assert.equal(v.steps[0].label, 'step 12 <script>')
  assert.deepEqual([...new Set(v.steps.map((s) => s.state))].sort(), ['active', 'done'])
  assert.equal(v.model.length, F.MAX_MODEL)
  assert.equal(F.workingView({ steps: [{ label: 'y'.repeat(300) }] }).steps[0].label.length, F.MAX_STEP_LABEL)
  assert.equal(F.workingView(null), null)
  assert.equal(F.workingView({ steps: [], model: '  ' }), null)
  assert.equal(F.stepLabel({ label: 'Draft', state: 'active' }), 'Draft, in progress')
})

test('renderers: the live line is the step in progress when no step is', () => {
  const done = [{ label: 'Reading your files', state: 'done' }]
  // A bot thinking, no steps: "Thinking" in progress.
  assert.deepEqual(F.workingView({ label: 'Thinking', model: 'M', steps: [] }), { steps: [{ label: 'Thinking', state: 'active' }], model: 'M' })
  // A provider phase after the steps, all done: the phase in progress, last.
  assert.deepEqual(F.workingView({ label: 'Loading the model', steps: done }).steps, [...done, { label: 'Loading the model', state: 'active' }])
  // A step already in progress: the live line (the same words) adds nothing.
  const active = [...done, { label: 'Searching the web', state: 'active' }]
  assert.deepEqual(F.workingView({ label: 'Searching the web', steps: active }).steps, active)
  // Still capped, the live line kept as the newest.
  const many = Array.from({ length: 12 }, (_, i) => ({ label: `s${i}`, state: 'done' }))
  const v = F.workingView({ label: 'Thinking', steps: many })
  assert.equal(v.steps.length, F.MAX_STEPS)
  assert.deepEqual(v.steps.at(-1), { label: 'Thinking', state: 'active' })
})

test('island: the composer view carries working when the conversation has it, and no key when not', () => {
  const sent = { id: null, body: 'Plan my week' }
  assert.deepEqual(I.composerView({ conversation: { ...BASE, working: WORKING }, sent, awaiting: true }).working, WORKING)
  assert.equal(C.conversationFrom({ ...BASE, working: WORKING }, 'manager').working.label, null)
  assert.equal('working' in I.composerView({ conversation: BASE, sent, awaiting: true }), false)
  assert.equal('working' in I.composerView({ conversation: null }), false)
})
