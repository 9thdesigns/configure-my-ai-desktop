'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { MAX_BADGE, badgeCount, applyBadge, createAppBadge } = require('../src/badge')
const { widgetStateFrom } = require('../src/widget-state')
const fixture = require('./fixtures/widget.json')

test('the count is a whole number in range', () => {
  assert.equal(badgeCount(3), 3)
  assert.equal(badgeCount(3.7), 3)
  assert.equal(badgeCount(-2), 0)
  assert.equal(badgeCount('junk'), 0)
  assert.equal(badgeCount(undefined), 0)
  assert.equal(badgeCount(1e9), MAX_BADGE)
})

test('applyBadge sets the clamped count and tolerates a missing API', () => {
  const calls = []
  assert.equal(applyBadge({ setBadgeCount: (n) => calls.push(n) }, '5'), 5)
  assert.equal(applyBadge({ setBadgeCount: (n) => calls.push(n) }, -1), 0)
  assert.deepEqual(calls, [5, 0])
  assert.equal(applyBadge({}, 2), 2)
})

test('the bridge sends the badge over IPC and main gates it to app frames', () => {
  const preload = fs.readFileSync(path.join(__dirname, '..', 'src', 'preload.js'), 'utf8')
  assert.match(preload, /setBadge: \(n\) => ipcRenderer\.send\('cfa:set-badge', Number\(n\) \|\| 0\)/)
  const main = fs.readFileSync(path.join(__dirname, '..', 'src', 'main.js'), 'utf8')
  assert.match(main, /ipcMain\.on\('cfa:set-badge', \(event, n\) => \{\n\s+if \(!fromAppFrame\(event\)\) return\n\s+appBadge\.fromPage\(n\)/)
  // The widget store drives it: a moved count, a workspace switch, sign-out.
  assert.match(main, /widgetStore\.onChange\(\(state\) => appBadge\.fromState\(state\)\)/)
})

function fakeApp () {
  const counts = []
  const overlays = []
  return { counts, overlays, app: { setBadgeCount: (n) => counts.push(n) }, setOverlay: (n) => overlays.push(n) }
}

test('the app icon shows the active workspace\'s Tasks count, live, and clears at 0', () => {
  const { app, counts, overlays, setOverlay } = fakeApp()
  const badge = createAppBadge({ app, setOverlay })
  const state = (tasks, id = 'w1') => widgetStateFrom({ ...fixture, tasks, workspace: { id, name: id } })

  badge.fromState(state(3))
  badge.fromState(state(3)) // the feed refetched, nothing moved: no repaint
  badge.fromState(state(5)) // a task started
  badge.fromState(state(1, 'w2')) // switched workspace
  badge.fromState(state(0)) // all collected
  assert.deepEqual(counts, [3, 5, 1, 0])
  assert.deepEqual(overlays, [3, 5, 1, 0], 'the Windows overlay follows the same number')
})

test('signing out clears it; the page\'s alert count is used only when the feed has no Tasks count', () => {
  const { app, counts, setOverlay } = fakeApp()
  const badge = createAppBadge({ app, setOverlay })
  badge.fromState(widgetStateFrom({ ...fixture, tasks: 4 }))
  badge.fromPage(7) // the site's bot alerts: the Tasks count owns the icon
  assert.equal(badge.count(), 4)
  badge.fromState(null) // signed out
  assert.equal(badge.count(), 0)

  const older = widgetStateFrom({ ...fixture, tasks: undefined }) // an older site
  assert.equal(older.tasks, null)
  badge.fromState(older)
  badge.fromPage(2)
  assert.equal(badge.count(), 2)
  assert.deepEqual(counts, [4, 0, 2])
})
