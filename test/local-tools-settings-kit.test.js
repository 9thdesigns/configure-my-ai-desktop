// The Computer Access settings window in the settings kit's look (t763u):
// its own sheet, loaded after the shared one and allowed by the window's
// CSP, scoped to body.set-window so the approval card is untouched, with
// the 36x20 switch and the r12 hairline rows.

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const read = (f) => fs.readFileSync(path.join(__dirname, '../src', f), 'utf8')
const HTML = read('local-tools-settings.html')
const CSS = read('local-tools-settings.css')

test('the window loads the kit sheet after the shared one, under its CSP', () => {
  const shared = HTML.indexOf('href="local-tools.css"')
  const kit = HTML.indexOf('href="local-tools-settings.css"')
  assert.ok(shared > 0 && kit > shared)
  assert.match(HTML, /style-src 'self'/)
  assert.match(HTML, /<body class="set-window">/)
})

test('every rule is scoped to the settings window, so the approval card keeps its look', () => {
  const selectors = CSS.replace(/\/\*[\s\S]*?\*\//g, '').match(/^[^@{}\s][^{}]*(?=\{)/gm) || []
  assert.ok(selectors.length > 10)
  for (const sel of selectors) assert.match(sel, /body\.set-window/, sel)
  assert.doesNotMatch(read('local-tools-card.html'), /set-window|local-tools-settings\.css/)
})

test('switches are the compact 36x20 kind and rows are r12 hairline cards', () => {
  assert.match(CSS, /width: 36px;\s*height: 20px;/)
  assert.match(CSS, /:checked::after \{ transform: translateX\(16px\)/)
  assert.match(CSS, /label\.switch \{[^}]*border-radius: 12px;/)
})
