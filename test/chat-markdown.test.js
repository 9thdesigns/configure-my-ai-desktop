// The island's and quick chat's markdown (src/chat-markdown.js): what it
// parses, that links are http(s)/mailto only, and that a reply cut off inside
// a code fence (streaming) is still a code block.

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const M = require('../src/chat-markdown')

test('bold, lists, a fenced code block and a table', () => {
  const blocks = M.parse('Here is **the plan**:\n\n- one\n- two\n\n1. first\n2. second\n\n```js\nconst a = 1\n```\n\n| Name | Count |\n|---|--:|\n| a | 1 |\n| b | 2 |')
  assert.deepEqual(blocks.map((b) => b.type), ['p', 'ul', 'ol', 'code', 'table'])
  assert.deepEqual(M.inline('Here is **the plan**:').map((n) => n.t), ['text', 'strong', 'text'])
  assert.deepEqual(blocks[1].items.map((i) => i.text), ['one', 'two'])
  assert.deepEqual(blocks[3], { type: 'code', lang: 'js', text: 'const a = 1', open: false })
  assert.deepEqual(blocks[4].head, ['Name', 'Count'])
  assert.deepEqual(blocks[4].align, [null, 'right'])
  assert.deepEqual(blocks[4].rows, [['a', '1'], ['b', '2']])
  assert.equal(M.tableText(blocks[4]), 'Name\tCount\na\t1\nb\t2')
})

test('streaming: an open fence is a code block; a table with no rule row yet is text', () => {
  const blocks = M.parse('Try this:\n\n```python\nprint("hi")\nfor x in')
  assert.deepEqual(blocks.at(-1), { type: 'code', lang: 'python', text: 'print("hi")\nfor x in', open: true })
  assert.deepEqual(M.parse('| a | b |').map((b) => b.type), ['p'])
})

test('links: http(s) and mailto only; anything else stays text', () => {
  assert.equal(M.safeHref('https://example.com/a?b=1'), 'https://example.com/a?b=1')
  assert.equal(M.safeHref('mailto:dave@example.com'), 'mailto:dave@example.com')
  for (const bad of ['javascript:alert(1)', 'JAVASCRIPT:alert(1)', 'data:text/html,<b>', 'file:///etc/passwd', '/relative', 'vbscript:x']) assert.equal(M.safeHref(bad), null, bad)
  assert.deepEqual(M.inline('[click](javascript:alert(1))'), [{ t: 'text', v: 'click' }])
  const [link] = M.inline('[docs](https://example.com)')
  assert.deepEqual(link, { t: 'link', href: 'https://example.com', c: [{ t: 'text', v: 'docs' }] })
  assert.equal(M.inline('see https://example.com/x.')[1].href, 'https://example.com/x', 'a bare url, its trailing full stop left out')
})

test('HTML in a reply is text, never markup: the renderer builds nodes only', () => {
  assert.deepEqual(M.inline('<img src=x onerror=alert(1)>'), [{ t: 'text', v: '<img src=x onerror=alert(1)>' }])
  const src = fs.readFileSync(path.join(__dirname, '../src/chat-markdown.js'), 'utf8')
  assert.doesNotMatch(src, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|new Function/)
})

test('plain text has no markdown (it stays one text node in the bubble)', () => {
  assert.equal(M.hasMarkdown('On it.\n\nDone.'), false)
  assert.equal(M.hasMarkdown('**done**'), true)
  assert.equal(M.hasMarkdown('- a\n- b'), true)
})
