// Link previews in the island and quick chat (src/link-previews.js,
// src/link-preview-fetch.js): which links get a card (the web's rules),
// how the server's answer becomes a card or a chip, and how main asks the
// server.

const test = require('node:test')
const assert = require('node:assert/strict')
const LP = require('../src/link-previews')
const { createLinkPreviewFetcher } = require('../src/link-preview-fetch')

test('a link inside a code block or inline code gets no card', () => {
  const text = 'Run this:\n\n```\ncurl https://api.github.com/users/9thdesigns\n```\n\nor `https://www.nytimes.com` — see https://github.com/9thdesigns'
  assert.deepEqual(LP.previewUrls(text), ['https://github.com/9thdesigns'])
})

test('internal, file, mailto, IP, private-TLD, credential and odd-port links get no card', () => {
  const text = [
    'https://configuremyai.com/chats/1',
    'https://app.configuremyai.com/x',
    'https://cma-pr-12.herokuapp.com/',
    'https://example.org/report.pdf',
    'mailto:dave@example.org',
    'http://192.168.1.10/admin',
    'http://printer.local/',
    'http://localhost:3000/',
    'https://user:pw@example.org/',
    'https://example.org:8443/',
    '[docs](https://docs.github.com/en)',
  ].join('\n\n')
  assert.deepEqual(LP.previewUrls(text), ['https://docs.github.com/en'])
})

test('four outside links: three cards, in reading order, a repeat (or its #fragment) counted once', () => {
  const text = 'https://github.com/9thdesigns and https://github.com/9thdesigns#top, then <https://www.nytimes.com>, [one](https://a.example.org/1) and https://b.example.org/2'
  assert.deepEqual(LP.previewUrls(text), ['https://github.com/9thdesigns', 'https://www.nytimes.com/', 'https://a.example.org/1'])
  assert.equal(LP.previewUrls(text).length, LP.MAX_CARDS)
})

test('the server answer: a card, a chip, and an older answer with no kind (a card)', () => {
  const card = LP.normalize({ kind: 'card', url: 'https://github.com/9thdesigns', domain: 'github.com', site_name: 'GitHub', title: '9th Designs', description: 'Product studio', image: 'https://avatars.githubusercontent.com/u/1', favicon: 'https://github.com/favicon.ico' }, 'https://github.com/9thdesigns')
  assert.deepEqual(card, { kind: 'card', url: 'https://github.com/9thdesigns', domain: 'github.com', site_name: 'GitHub', title: '9th Designs', description: 'Product studio', image: 'https://avatars.githubusercontent.com/u/1', favicon: 'https://github.com/favicon.ico' })
  const old = LP.normalize({ url: 'https://x.org/a', domain: 'x.org', title: 'A page', image: 'javascript:alert(1)' }, 'https://x.org/a')
  assert.equal(old.kind, 'card')
  assert.equal(old.image, '', 'only http(s) pictures')
  const long = 'https://www.nytimes.com/' + 'section/'.repeat(10)
  const chip = LP.normalize({ kind: 'chip', url: long, domain: 'nytimes.com', title: 'nytimes.com', favicon: 'https://www.google.com/s2/favicons?domain=nytimes.com' }, long)
  assert.equal(chip.kind, 'chip')
  assert.equal(chip.domain, 'nytimes.com')
  assert.ok(chip.path.length <= 48 && chip.path.endsWith('…'), 'the path shortened to 48 characters')
  assert.equal(LP.normalize(null, 'https://x.org/'), null)
})

test('main asks /mobile-api/link_preview on the session; 200 → card data, 204 → none, 429/5xx/offline → retry later', async () => {
  const calls = []
  const answers = { 'https://a.org/': { status: 200, json: { title: 'A' } }, 'https://b.org/': { status: 204 }, 'https://c.org/': { status: 429 }, 'https://d.org/': { status: 0 } }
  const fetchPreview = createLinkPreviewFetcher({ request: async (req) => { calls.push(req); return answers[decodeURIComponent(req.path.split('url=')[1])] } })
  assert.deepEqual(await fetchPreview('https://a.org/'), { status: 200, data: { title: 'A' } })
  assert.equal(calls[0].method, 'GET')
  assert.equal(calls[0].path, '/mobile-api/link_preview?url=https%3A%2F%2Fa.org%2F')
  assert.deepEqual(await fetchPreview('https://b.org/'), { status: 204 })
  assert.equal(await fetchPreview('https://c.org/'), null)
  assert.equal(await fetchPreview('https://d.org/'), null)
  const before = calls.length
  for (const bad of ['javascript:alert(1)', 'file:///etc/passwd', 'https://x.org/' + 'a'.repeat(3000), 42]) assert.equal(await fetchPreview(bad), null)
  assert.equal(calls.length, before, 'nothing but http(s) URLs is sent')
})
