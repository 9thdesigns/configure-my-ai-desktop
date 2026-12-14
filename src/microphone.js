// The microphone for the site's live voice chat (window.cmaiDesktop.microphone,
// the web's voice_chat_controller.js, Parity P8).
//
// request() asks the OS before the page calls getUserMedia: on macOS that
// is TCC (systemPreferences.askForMediaAccess), which shows the system
// prompt once and answers from the stored choice after that. Chromium's own
// grant is main.js's restrictPermissions (grantMicrophone), unchanged: this
// only lets the page know up front, so a refusal shows "Allow the microphone
// to talk" with Settings instead of a failed getUserMedia.
//
// openSettings() opens the OS microphone privacy pane — a fixed URL per
// platform; nothing from a renderer is ever opened here.
const SETTINGS_URLS = Object.freeze({
  darwin: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone',
  win32: 'ms-settings:privacy-microphone',
})

function createMicrophone ({ platform = process.platform, systemPreferences, openExternal } = {}) {
  const status = () => {
    if (platform !== 'darwin' && platform !== 'win32') return 'granted'
    try {
      return systemPreferences?.getMediaAccessStatus?.('microphone') || 'unknown'
    } catch {
      return 'unknown'
    }
  }

  return {
    async request () {
      const now = status()
      if (now === 'granted') return { granted: true, status: now }
      // Windows has no prompt to raise: its own setting decides.
      if (platform !== 'darwin') return { granted: now !== 'denied', status: now }
      if (now === 'denied' || now === 'restricted') return { granted: false, status: now }
      let granted = false
      try {
        granted = Boolean(await systemPreferences.askForMediaAccess('microphone'))
      } catch {
        granted = false
      }
      return { granted, status: granted ? 'granted' : 'denied' }
    },

    openSettings () {
      const url = SETTINGS_URLS[platform]
      if (!url || typeof openExternal !== 'function') return false
      Promise.resolve(openExternal(url)).catch(() => {})
      return true
    },
  }
}

module.exports = { createMicrophone, SETTINGS_URLS }
