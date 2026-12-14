// The island composer's "/" menu (src/slash-menu.js, src/composer-menu.js):
// the web's rules for when it opens, how it filters and what a pick sends,
// and how main asks GET /composer/menu (a minute's cache, plain strings).

const test = require('node:test')
const assert = require('node:assert/strict')
const S = require('../src/slash-menu')
const { createComposerMenuFetcher } = require('../src/composer-menu')

const MENU = {
  skills: [{ id: 'pdf_tools', key: 'pdf_tools', name: 'PDF tools', summary: 'Read and fill PDFs' }, { id: 'taught:3', key: 'weekly-report', name: 'Weekly report', summary: '' }],
  bots: [{ id: 7, slug: 'social-bot', name: 'Social Bot', paused: false, avatar: '<svg onload=alert(1)>' }],
  actions: [{ key: 'new_routine', label: 'New routine', prompt: 'Set up a new routine' }, { key: 'write_page', label: 'Write a page', prompt: 'Write a page' }],
}

test('"/" opens at the start or after a space, never mid-word', () => {
  assert.deepEqual(S.slashAt('/', 1), { start: 0, query: '' })
  assert.deepEqual(S.slashAt('hi /wri', 7), { start: 3, query: 'wri' })
  assert.equal(S.slashAt('and/or', 6), null)
  assert.equal(S.slashAt('http://x', 8), null)
})

test('fuzzy filter: sections in order, best first; "wap" finds Write a page', () => {
  assert.deepEqual(S.filterMenu(MENU, '').map((e) => e.section), ['skills', 'skills', 'bots', 'actions', 'actions'])
  assert.deepEqual(S.filterMenu(MENU, 'wap').map((e) => e.item.label || e.item.name), ['Write a page'])
  assert.deepEqual(S.filterMenu(MENU, 'scl').map((e) => e.item.slug), ['social-bot'])
})

test('a pick: the /word comes out; the chip label and the sentence it sends', () => {
  assert.deepEqual(S.removeSlashWord('hello /wri world', 6, 10), { text: 'hello world', caret: 6 })
  const write = { section: 'actions', item: MENU.actions[1] }
  const pdf = { section: 'skills', item: MENU.skills[0] }
  assert.equal(S.chipLabel(write), '/write-a-page')
  assert.equal(S.chipLabel(pdf), '/pdf-tools')
  assert.equal(S.chipSentence(write, ' about our coffee menu '), 'Write a page: about our coffee menu')
  assert.equal(S.chipSentence(write, ''), 'Write a page', 'Enter on an empty field sends the chip alone')
  assert.equal(S.chipSentence(pdf, 'fill this'), 'Use the PDF tools skill: fill this')
})

test('the server lists are kept to plain strings: no faces, no odd slugs', () => {
  const clean = S.sanitizeMenu({ ...MENU, bots: [...MENU.bots, { id: 8, slug: 'bad slug"><b>', name: 'X' }] })
  assert.deepEqual(clean.bots, [{ id: '7', slug: 'social-bot', name: 'Social Bot', paused: false }])
  assert.equal(clean.skills.length, 2)
  assert.equal(S.sanitizeMenu('nope'), null)
})

test('main asks GET /composer/menu once a minute; a failure is not kept', async () => {
  let t = 0
  const calls = []
  let status = 500
  const fetchMenu = createComposerMenuFetcher({ now: () => t, request: async (req) => { calls.push(req); return { status, json: MENU } } })
  assert.equal(await fetchMenu(), null)
  status = 200
  const menu = await fetchMenu()
  assert.equal(menu.actions[1].label, 'Write a page')
  assert.deepEqual(calls.map((c) => [c.method, c.path]), [['GET', '/composer/menu'], ['GET', '/composer/menu']])
  t += 30_000
  await fetchMenu()
  assert.equal(calls.length, 2, 'cached for a minute')
  t += 31_000
  await fetchMenu()
  assert.equal(calls.length, 3)
})
