// The native "Update Ready" prompt is only for a build newer than the one
// running (src/updater.js isNewer): a cached download of the current or an
// older version never offers a restart.

const test = require('node:test')
const assert = require('node:assert/strict')
// updater.js reads electron at load; a stand-in keeps the test pure.
const electronId = require.resolve('electron')
require.cache[electronId] = { id: electronId, filename: electronId, loaded: true, exports: { app: {}, dialog: {} } }
const { isNewer } = require('../src/updater')

test('only a newer build is an update', () => {
  assert.equal(isNewer('0.9.13', '0.9.12'), true)
  assert.equal(isNewer('0.10.0', '0.9.12'), true)
  assert.equal(isNewer('v1.0.0', '0.9.12'), true)
  assert.equal(isNewer('0.9.12', '0.9.12'), false, 'the running build')
  assert.equal(isNewer('0.9.11', '0.9.12'), false, 'an older build')
  assert.equal(isNewer('0.9.12-beta.1', '0.9.12'), false)
  assert.equal(isNewer(null, '0.9.12'), true, 'an unknown version never hides an update')
})
