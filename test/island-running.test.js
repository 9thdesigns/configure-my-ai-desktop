// What is running on the workspace (the feed's `running`, Rails
// Desktop::WidgetFeed#running): the island's status says so instead of
// "All quiet", the composer's Tasks button lists it, and the menu bar title
// carries the count. Started on the web or the desktop alike.

const test = require('node:test')
const assert = require('node:assert/strict')
const fixture = require('./fixtures/widget.json')
const { widgetStateFrom } = require('../src/widget-state')
const I = require('../src/island-window')
const { trayTitle, trayTooltip } = require('../src/tray')

const quiet = (m) => ({ ...m, mood: 'idle', needs_count: 0, state: { ...m.state, waiting: null, status: 'idle', detail: '' } })
const base = { ...fixture, manager: quiet(fixture.manager), seats: fixture.seats.map(quiet), focused_bot_id: 'manager', needs_you: 0 }
const RUN = { id: 'composer_run:9f1c2d3e-4b5a-4c6d-8e7f-0a1b2c3d4e5f', kind: 'composer_run', title: 'Draft the launch email', url: '/home', bot_id: null, bot_name: null }
const CODE = { id: 'code_session:5', kind: 'code_session', title: 'Fix the login bug', url: '/code/sessions/abc', bot_id: null, bot_name: null }
const withRunning = (running) => widgetStateFrom({ ...base, running }, { trusted: true })

test('running is validated: bad ids dropped, urls kept on our origin only, capped', () => {
  const state = withRunning([
    RUN,
    { ...CODE, url: 'https://evil.example/steal' },
    { id: 'not an id', title: 'x' },
    { id: 'chat:<script>', title: 'x' },
    'nope',
  ])
  assert.deepEqual(state.running.map((t) => t.id), [RUN.id, CODE.id])
  assert.match(state.running[0].url, /^https:\/\/.+\/home$/)
  assert.equal(state.running[1].url, null, 'a foreign url is never opened')
  assert.equal(withRunning(Array.from({ length: 50 }, (_, i) => ({ ...CODE, id: `chat:${i + 1}` }))).running.length, 20)
  assert.deepEqual(widgetStateFrom(base).running, [], 'an older server: nothing running')
})

test('idle but work in progress: the status says how much, in the working look', () => {
  const quietView = I.islandView(withRunning([]))
  assert.equal(quietView.chip.label, 'All quiet')
  assert.equal(quietView.idle, true)

  const view = I.islandView(withRunning([RUN, CODE]))
  assert.equal(view.idle, false)
  assert.equal(view.mode, 'working')
  assert.deepEqual(view.chip, { kind: 'working', label: '2 running' })
  assert.equal(view.bot.id, 'manager')
  assert.equal(view.detail, RUN.title)
  // The Manager's face works while anything runs (as in the chat), instead
  // of three dots over it.
  if (view.bot.avatar) assert.equal(view.bot.avatar.state, 'working')
})

test('the working face: a quiet CFA face takes `working`; a livelier one, or no face, is left alone', () => {
  const bot = { id: 'manager', name: 'Max', avatar: { key: 'k', tree: [], state: 'idle' } }
  assert.equal(I.workingFace(bot).avatar.state, 'working')
  assert.equal(bot.avatar.state, 'idle', 'not mutated')
  assert.equal(I.workingFace({ ...bot, avatar: { ...bot.avatar, state: undefined } }).avatar.state, 'working')
  for (const state of ['thinking', 'waiting', 'blocked', 'working']) {
    assert.equal(I.workingFace({ ...bot, avatar: { ...bot.avatar, state } }).avatar.state, state)
  }
  const picture = { id: 'manager', name: 'Max', avatar_url: 'https://configuremyai.com/logo.png' }
  assert.deepEqual(I.workingFace(picture), picture, 'pictures are animated by island.css instead')
})

test('a paused manager still reads Paused, not running', () => {
  const state = widgetStateFrom({ ...base, manager: { ...base.manager, state: { ...base.manager.state, status: 'paused' } }, running: [RUN] }, { trusted: true })
  assert.equal(I.islandView(state).chip.label, 'Paused')
})

test('the Tasks list: title, who is doing it, and whether it opens', () => {
  const rows = I.runningView(withRunning([RUN, { ...CODE, url: null }]))
  assert.deepEqual(rows, [
    { id: RUN.id, title: RUN.title, meta: 'Manager', openable: true },
    { id: CODE.id, title: CODE.title, meta: 'Code', openable: false },
  ])
})

test('the menu bar: needs-you first, then the running count, then just the name', () => {
  assert.equal(trayTitle(withRunning([])), 'Config My AI')
  assert.equal(trayTitle(withRunning([RUN, CODE])), 'Config My AI · 2 running')
  assert.equal(trayTitle({ ...withRunning([RUN]), needs_you: 3 }), 'Config My AI · 3')
  assert.match(trayTooltip(withRunning([RUN])), /— 1 running$/)
})
