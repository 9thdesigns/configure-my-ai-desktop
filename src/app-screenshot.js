'use strict'

// "Take a screenshot" in the app window's "+" menu (the site's
// pill_composer, Grok parity P1): window.cmaiDesktop.captureScreen() →
// { data, name, type } (data: base64), or null. The page stages it like a
// picked file. Only through the screen-share broker (screen-share.js), so
// the same consent holds as for the dock and the island:
//   * the "Let Manager see your screen" switch: when it is off, the person is
//     asked first (confirm()), and only a Yes turns it on;
//   * the macOS Screen Recording permission, its one-time explainer and the
//     "Viewing your screen" indicator, as for any capture;
//   * a refusal that has a settings link offers it (openSettings), and
//     nothing is sent.
// The app window itself is kept out of the picture (protect()), so the shot
// is what the person was looking at, not the composer.
//
//   createAppScreenshot({ screenShare, isEnabled, enable, confirm, protect, notify, openSettings })
//     → () → Promise<{ data, name, type } | null>
//
// Everything is injected (test/app-screenshot.test.js).

const KEY = 'app-window' // the broker's slot for this one-shot capture

function createAppScreenshot ({ screenShare, isEnabled = () => false, enable = () => {}, confirm = async () => false, protect = async (fn) => fn(), notify = async () => false, openSettings = () => {} } = {}) {
  let busy = false
  return async function captureScreen () {
    if (busy || !screenShare) return null
    busy = true
    try {
      if (!isEnabled()) {
        const yes = await Promise.resolve().then(confirm).catch(() => false)
        if (!yes) return null
        enable()
      }
      const result = await protect(() => screenShare.request({ reason: 'button', botId: KEY, source: 'display' })).catch(() => null)
      if (!result || result.status !== 'ok') {
        if (result && result.settingsUrl && (await Promise.resolve().then(() => notify(result)).catch(() => false))) openSettings(result.settingsUrl)
        return null
      }
      const held = screenShare.take(KEY)
      if (!held || !held.data || !held.data.length) return null
      const jpeg = held.mime === 'image/jpeg'
      return { data: Buffer.from(held.data).toString('base64'), name: jpeg ? 'Screenshot.jpg' : 'Screenshot.png', type: jpeg ? 'image/jpeg' : 'image/png' }
    } finally {
      busy = false
    }
  }
}

module.exports = { createAppScreenshot }
