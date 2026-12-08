// Grep guard for Grok Bot's chat (the shared spec): the old iMessage /
// iOS typing values must not creep back into either chat surface — no 15px
// typing dot, no bubble tail (::after masks, the 8px tail margin), no fixed
// 38px typing height, 17px typing pad, min-width 56 or .3s typing step —
// and the new values are what the bundled sheets set.

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const read = (f) => fs.readFileSync(path.join(__dirname, '../src', f), 'utf8')
const SHEETS = { 'widget.css': read('widget.css'), 'island.css': read('island.css') }
const strip = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '')

// Every rule (selector -> body) in a sheet, comments gone, @media unwrapped.
function rules (css) {
  const out = []
  const re = /([^{}]+)\{([^{}]*)\}/g
  let m
  while ((m = re.exec(strip(css)))) out.push({ selector: m[1].trim(), body: m[2] })
  return out
}

test('no 15px typing dot remains; every typing dot is 6px, 4px apart, hopping over 1.4s', () => {
  for (const [name, css] of Object.entries(SHEETS)) {
    const code = strip(css)
    assert.doesNotMatch(code, /--typing-dot-size:\s*15px/, `${name}: a 15px dot token`)
    for (const r of rules(css).filter((r) => /typing/.test(r.selector))) {
      assert.doesNotMatch(r.body, /\b15px\b/, `${name} ${r.selector}: 15px`)
      assert.doesNotMatch(r.body, /\b38px\b|\b17px\b|min-width:\s*56px/, `${name} ${r.selector}: the old typing bubble's size`)
    }
    assert.match(code, /--typing-dot-size:\s*6px/, `${name}: 6px dots`)
    assert.match(code, /--typing-dot-gap:\s*4px/, `${name}: 4px apart`)
    assert.match(code, /--typing-dur:\s*1\.4s/, `${name}: 1.4s`)
    assert.match(code, /@keyframes typing-hop\s*\{\s*0%, 60%, 100% \{ opacity: var\(--typing-lo\); transform: translateY\(0\); \}\s*30% \{ opacity: 1; transform: translateY\(var\(--typing-hop\)\); \}/, `${name}: the hop`)
    assert.doesNotMatch(code, /var\(--typing-(h|pad-x|step)\)|--typing-(h|pad-x|step):/, `${name}: the fixed height, side pad or .3s step`)
    assert.doesNotMatch(code, /\b0?\.3s\b[^;]*typing|typing[^;]*\b(0?\.3s|300ms)\b/, `${name}: a .3s typing step`)
  }
})

test('no bubble tail remains: no ::after on a bubble or the typing bubble, no tail margin', () => {
  const bubble = /\.message|\.typing|\.compose-line|\.compose-typing/
  for (const [name, css] of Object.entries(SHEETS)) {
    for (const r of rules(css)) {
      for (const sel of r.selector.split(',').map((s) => s.trim())) {
        if (bubble.test(sel)) assert.doesNotMatch(sel, /::?after/, `${name}: ${sel}`)
      }
    }
    const code = strip(css)
    assert.doesNotMatch(code, /--bubble-tail-w/, `${name}: the tail width`)
    assert.doesNotMatch(code, /radial-gradient\(100% 85%/, `${name}: the tail mask`)
  }
})

test('the bubble tokens are the spec\'s, light and dark; the default person bubble is one token (D1)', () => {
  const w = strip(SHEETS['widget.css'])
  for (const pair of ['--bubble-font: 15px', '--bubble-leading: 22px', '--bubble-pad-y: 7px', '--bubble-pad-x: 12px', '--bubble-radius: 18px', '--bubble-join: 6px', '--bubble-max: min(80%, 560px, calc(100% - 82px))', '--bubble-gap-same: 4px', '--bubble-gap-change: 16px']) assert.ok(w.includes(pair), pair)
  const light = w.slice(w.indexOf('--bubble-font: 15px'), w.indexOf('@media (prefers-color-scheme: dark)'))
  const dark = w.slice(w.indexOf('@media (prefers-color-scheme: dark)'))
  for (const pair of ['--bubble-user-bg: #1c1c1c', '--bubble-user-ink: #ffffff', '--bubble-bot-bg: #1c1c1c0f', '--bubble-bot-ink: #1c1c1c', '--bubble-spec-reply: #ffffff29', '--bubble-spec-user: #ffffff0f', '--bubble-hair: #1c1c1c0f', '--typing-dot-ink: #1c1c1c8f']) assert.ok(light.includes(pair), `light ${pair}`)
  for (const pair of ['--bubble-user-bg: #f5f5f52e', '--bubble-user-ink: #f5f5f5', '--bubble-bot-bg: #f5f5f50a', '--bubble-bot-ink: #f5f5f5', '--bubble-spec-reply: #ffffff08', '--bubble-spec-user: #ffffff03', '--bubble-hair: #f5f5f50a', '--typing-dot-ink: #f5f5f58a']) assert.ok(dark.includes(pair), `dark ${pair}`)
  // The island is dark: the dark values.
  const i = strip(SHEETS['island.css'])
  for (const pair of ['--bubble-user-bg: #f5f5f52e', '--bubble-bot-bg: #f5f5f50a', '--bubble-spec-reply: #ffffff08', '--bubble-hair: #f5f5f50a', '--typing-dot-ink: #f5f5f58a', '--bubble-join: 6px', '--bubble-pad-y: 7px']) assert.ok(i.includes(pair), `island ${pair}`)
  // No iMessage blue or grey left as a bubble fill.
  for (const [name, css] of Object.entries(SHEETS)) assert.doesNotMatch(strip(css), /--bubble-(user|bot)-bg:\s*(#0071e3|#e5e5ea|#26262a)/i, name)
})
