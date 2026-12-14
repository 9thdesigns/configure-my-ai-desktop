// Parity P8: the microphone bridge behind the site's live voice chat (src/microphone.js).
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createMicrophone, SETTINGS_URLS } = require('../src/microphone')

const prefs = (state, answer = true) => {
  const asked = []
  return {
    asked,
    getMediaAccessStatus: () => state,
    askForMediaAccess: async (kind) => { asked.push(kind); return answer },
  }
}

test('macOS asks TCC once when undecided, and reports the answer', async () => {
  const sp = prefs('not-determined', true)
  const mic = createMicrophone({ platform: 'darwin', systemPreferences: sp })
  assert.deepEqual(await mic.request(), { granted: true, status: 'granted' })
  assert.deepEqual(sp.asked, ['microphone'])

  const no = createMicrophone({ platform: 'darwin', systemPreferences: prefs('not-determined', false) })
  assert.deepEqual(await no.request(), { granted: false, status: 'denied' })
})

test('a stored refusal is not asked again, and an existing grant answers at once', async () => {
  const denied = prefs('denied')
  assert.equal((await createMicrophone({ platform: 'darwin', systemPreferences: denied }).request()).granted, false)
  assert.deepEqual(denied.asked, [])
  const granted = prefs('granted')
  assert.equal((await createMicrophone({ platform: 'darwin', systemPreferences: granted }).request()).granted, true)
  assert.deepEqual(granted.asked, [])
})

test('Windows follows its own setting; Linux has no OS gate', async () => {
  assert.equal((await createMicrophone({ platform: 'win32', systemPreferences: prefs('denied') }).request()).granted, false)
  assert.equal((await createMicrophone({ platform: 'win32', systemPreferences: prefs('granted') }).request()).granted, true)
  assert.equal((await createMicrophone({ platform: 'linux' }).request()).granted, true)
})

test('Settings opens only the fixed privacy pane for the platform', () => {
  const opened = []
  const openExternal = async (url) => { opened.push(url) }
  assert.equal(createMicrophone({ platform: 'darwin', openExternal }).openSettings(), true)
  assert.equal(createMicrophone({ platform: 'win32', openExternal }).openSettings(), true)
  assert.equal(createMicrophone({ platform: 'linux', openExternal }).openSettings(), false)
  assert.deepEqual(opened, [SETTINGS_URLS.darwin, SETTINGS_URLS.win32])
})
