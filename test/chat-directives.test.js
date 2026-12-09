// The Manager's action tags (src/chat-directives.js): taken out of every
// reply the island and quick chat show, code left alone, a tag cut off
// mid-stream held back; and main's validation runs every assistant text
// through it (widget-chat.js, widget-threads.js, widget-state.js,
// island-composer.js), never what the user typed.

const test = require('node:test')
const assert = require('node:assert/strict')
const D = require('../src/chat-directives')
const chat = require('../src/widget-chat')
const threads = require('../src/widget-threads')
const { widgetStateFrom } = require('../src/widget-state')
const composer = require('../src/island-composer')

// The reply Dave saw.
const DAVE = "Great! Now, let's confirm the creation of the Trading Bot.\n\n<open_chat config=\"9th Coding System (7fbb822a-55e1-4c2a-9f43-1b2c3d4e5f60)\" summary=\"Confirm bot creation: Trading Bot\" />\n\nI'll wait for you there."
const CLEAN = "Great! Now, let's confirm the creation of the Trading Bot.\n\nI'll wait for you there."
// No "<" that starts a tag, and nothing of open_chat's.
const leaks = (text) => /<\/?[A-Za-z]/.test(text) || /open_chat|config=|summary=/.test(text)

test('the open_chat tag Dave saw is taken out, and read as a directive', () => {
  assert.deepEqual(D.extract(DAVE), {
    text: CLEAN,
    directives: [{ name: 'open_chat', attrs: { config: '9th Coding System (7fbb822a-55e1-4c2a-9f43-1b2c3d4e5f60)', summary: 'Confirm bot creation: Trading Bot' } }],
  })
  assert.equal(D.strip(DAVE), CLEAN)
  assert.equal(D.hasDirective(DAVE), true)
  assert.equal(D.hasDirective(CLEAN), false)
})

test('any tag goes: unknown, paired (the words between stay), several, across lines; the gap is tidied', () => {
  assert.equal(D.strip('Done <open_chat config="x" />.'), 'Done.')
  assert.equal(D.strip('One <run_task id="7"/> two'), 'One two')
  assert.equal(D.strip('<thinking>plan</thinking> then'), 'plan then')
  assert.equal(D.strip('x <b>bold</b> y'), 'x bold y')
  assert.equal(D.strip('A\n<open_chat\n  config="a"\n  summary="b > c"\n/>\nB'), 'A\n\nB')
  assert.equal(D.strip('<foo/><bar baz/>'), '')
  assert.equal(D.strip('Text <unknown-thing a=1 b c=\'2\'>'), 'Text')
  assert.deepEqual(D.extract('<a x="1 &amp; 2" flag/>').directives, [{ name: 'a', attrs: { x: '1 & 2', flag: true } }])
  // Attribute names can't reach the prototype.
  assert.equal(Object.getPrototypeOf(D.extract('<a __proto__="x"/>').directives[0].attrs), Object.prototype)
})

test('code is left alone: fenced blocks (closed or still open) and inline code', () => {
  const fenced = 'Use this:\n\n```xml\n<open_chat config="x" />\n```\n\nThen <open_chat config="y"/> done.'
  assert.equal(D.strip(fenced), 'Use this:\n\n```xml\n<open_chat config="x" />\n```\n\nThen done.')
  assert.equal(D.strip('~~~\n<a/>\n~~~'), '~~~\n<a/>\n~~~')
  assert.equal(D.strip('Write `<open_chat/>` or ``a `<b/>` c``.'), 'Write `<open_chat/>` or ``a `<b/>` c``.')
  assert.equal(D.strip('Streaming:\n```html\n<div class="x">', { streaming: true }), 'Streaming:\n```html\n<div class="x">')
})

test('what is not a tag stays: comparisons, generics, autolinks, emails, stray brackets', () => {
  for (const text of ['a < b and c > d', 'a <= b', 'Vec<String> and Map<K, V>', 'see <https://example.com/x>', 'mail <ada@example.com>', '<3 you', '1 <2', 'x << y']) {
    assert.equal(D.strip(text), text, text)
  }
  assert.equal(D.strip(''), '')
  assert.equal(D.strip(null), '')
  assert.equal(D.strip(undefined), '')
})

test('streaming: every prefix of the reply shows no tag text, and the text only grows', () => {
  let before = ''
  for (let n = 0; n <= DAVE.length; n++) {
    const shown = D.strip(DAVE.slice(0, n), { streaming: true })
    assert.equal(leaks(shown), false, `prefix ${n}: ${JSON.stringify(shown)}`)
    assert.ok(shown.trimEnd().startsWith(before.trimEnd()) || before.trimEnd().startsWith(shown.trimEnd()), `prefix ${n}`)
    before = shown
  }
  assert.equal(D.strip(DAVE, { streaming: true }).trimEnd(), CLEAN)
})

test('streaming: only the start of a well-formed tag is held, and only at the end', () => {
  assert.equal(D.strip('Next <open_chat config="9th Cod', { streaming: true }), 'Next')
  assert.equal(D.strip('Next <', { streaming: true }), 'Next')
  assert.equal(D.strip('Next </op', { streaming: true }), 'Next')
  assert.equal(D.strip('Next <open_chat summary="a < b', { streaming: true }), 'Next')
  // Not a tag after all: shown at once.
  assert.equal(D.strip('if count <limit, stop', { streaming: true }), 'if count <limit, stop')
  assert.equal(D.strip('a < b', { streaming: true }), 'a < b')
  assert.equal(D.strip('Vec<Str', { streaming: true }), 'Vec<Str')
  // Without streaming nothing is held: an unfinished "<x" is just text.
  assert.equal(D.strip('Next <open'), 'Next <open')
  // A runaway "tag" longer than MAX_HOLD is let go.
  const long = `Next <a b="${'x'.repeat(D.MAX_HOLD + 10)}`
  assert.equal(D.strip(long, { streaming: true }), long)
})

test('main: assistant and system messages lose their tags; the user\'s own text is kept as typed', () => {
  const c = chat.conversationFrom({ bot_id: 'manager', messages: [
    { id: 1, role: 'user', body: 'Please <b>make</b> it' },
    { id: 2, role: 'assistant', body: DAVE },
    { id: 3, role: 'assistant', body: '<open_chat config="x" />' },
    { id: 4, role: 'system', body: 'Note <x/>' },
  ], pending: { id: 9, kind: 'approval', prompt: 'Create it? <open_chat config="x"/>', detail: '<run a="1"/>Trading Bot' } }, 'manager')
  assert.deepEqual(c.messages.map((m) => [m.id, m.body]), [['1', 'Please <b>make</b> it'], ['2', CLEAN], ['4', 'Note']])
  assert.equal(c.pending.prompt, 'Create it?')
  assert.equal(c.pending.detail, 'Trading Bot')
})

test('main: a thread preview and a seat\'s detail lose their tags', () => {
  const rows = threads.threadsFrom({ threads: [{ id: 'a', title: 'Trading Bot', preview: 'Confirm it. <open_chat config="x" />' }] })
  assert.equal(rows[0].preview, 'Confirm it.')
  const state = widgetStateFrom({ workspace: { id: 'w1', name: 'W' }, seats: [{ bot_id: 'b1', name: 'B', state: { detail: 'Waiting <open_chat config="x"/>' } }] })
  assert.equal(state.seats[0].state.detail, 'Waiting')
})

test('main: the island\'s streaming reply holds back a tag cut off at the end, and drops it once whole', () => {
  const sent = { id: 's', body: 'Make a trading bot' }
  const conversation = { messages: [{ id: 's', role: 'user', body: 'Make a trading bot' }] }
  const view = (body, streaming) => composer.composerView({ conversation, sent, awaiting: streaming, live: { id: 'r', body, streaming } })
  const cut = DAVE.slice(0, DAVE.indexOf('summary'))
  assert.equal(view(cut, true).reply.body, "Great! Now, let's confirm the creation of the Trading Bot.")
  assert.equal(view(cut, true).reply.streaming, true)
  assert.equal(view(DAVE, false).reply.body, CLEAN)
  // Nothing but a tag so far: no reply line yet.
  assert.equal(view('<open_chat con', true).reply, null)
})
