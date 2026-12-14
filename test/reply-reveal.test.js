// The island's reply reveal (src/reply-reveal.js, Parity P12): whole words,
// at least 40 chars/s, never more than 600ms behind, and never half-open
// markdown.

const test = require('node:test')
const assert = require('node:assert/strict')
const RR = require('../src/reply-reveal')

test('rate: a 40 chars/s floor, and enough to clear the backlog within 600ms (250ms at the settle)', () => {
  assert.equal(RR.MIN_CPS, 40)
  assert.equal(RR.CATCH_UP_MS, 600)
  assert.equal(RR.SETTLE_CATCH_UP_MS, 250)
  assert.equal(RR.revealRate(0), 40)
  assert.equal(RR.revealRate(600), 1000)
})

test('step: a whole beat landing at once is shown within 600ms, not at once', () => {
  const text = 'word '.repeat(400)
  let state = { shown: 0 }
  let t = 0
  const at = []
  while (state.shown < text.length && t < 2000) { state = RR.step(state, text, 16); t += 16; at.push([t, state.shown]) }
  assert.ok(t <= 616, `done by 600ms (took ${t})`)
  assert.ok(at.find(([ms]) => ms >= 300)[1] < text.length, 'not dumped at once')
})

test('safePrefix: whole words only', () => {
  assert.equal(RR.safePrefix('Hello there friend', 8), 'Hello')
  assert.equal(RR.safePrefix('Hello there', 99), 'Hello there')
})

test('safePrefix: an open **, ~~, inline backtick or link waits until it closes', () => {
  const t = 'Try **this one** with `code`, a [link](https://example.com) and ~~not that~~ done'
  for (let n = 1; n < t.length; n++) {
    const shown = RR.safePrefix(t, n)
    assert.ok(t.startsWith(shown), `${n}: a prefix`)
    assert.equal(shown.split('**').length % 2, 1, `${n}: ** balanced in ${JSON.stringify(shown)}`)
    assert.equal(shown.split('~~').length % 2, 1, `${n}: ~~ balanced`)
    assert.equal((shown.match(/`/g) || []).length % 2, 0, `${n}: backticks balanced`)
    assert.ok(!/\[[^\]]*$|\]\([^)]*$/.test(shown), `${n}: no half link in ${JSON.stringify(shown)}`)
  }
})

test('safePrefix: an open fence grows as code (no inline holds inside it); a table row waits for its line to end', () => {
  const code = 'Run:\n\n```sh\necho **x\nnpm run lint\n```\n\nDone now'
  assert.equal(RR.safePrefix(code, code.indexOf('npm run')), 'Run:\n\n```sh\necho **x')
  assert.ok(RR.safePrefix(code, code.indexOf('Done')).includes('```sh\necho **x\nnpm run lint\n```'))
  const table = 'Plan:\n\n| Day | Focus |\n|---|---|\n| Mon | Calls |\n| Thu | Wri'
  assert.ok(!RR.safePrefix(table, table.length - 1).includes('| Thu'), 'the row being typed waits')
})

test('the island follows while within 80px of the bottom', () => {
  assert.equal(RR.FOLLOW_SLACK, 80)
})
