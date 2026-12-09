'use strict'

// "Sign in again" on a Manager reply's notice (kind runtime_login_expired,
// docs/desktop-widget.md → Conversations → messages): the person's coding-CLI
// login on one of their computers expired, so the Manager answered on the
// web instead.
//
//   - The notice is about THIS computer (the companion's device id, from
//     agent.status(), is the notice's device_id): the CLI's own sign-in opens
//     here in a terminal window (agent-installer.js signIn, as the Devices
//     page's button does).
//   - Another computer, or this one when that can't open: the server is
//     asked to start the sign-in there (POST /devices/:id/runtime-login) and
//     the app window opens on its sign-in page (the answer's sign_in_url,
//     ours only; else /devices/:id/sign-in).
//
// Pure: Electron, the companion and the feed are injected
// (test/runtime-sign-in.test.js). → { via: 'local' | 'web', opened }

const { APP_URL, isAppUrl } = require('./url-policy')

function signInPageUrl (deviceId, answer) {
  const given = answer && answer.json && typeof answer.json.sign_in_url === 'string' ? answer.json.sign_in_url : null
  if (given) {
    try {
      const url = new URL(given, APP_URL).toString()
      if (isAppUrl(url)) return url
    } catch {}
  }
  return `${APP_URL}/devices/${encodeURIComponent(deviceId)}/sign-in`
}

function createRuntimeSignIn ({ agent = null, feed, openInApp, record = () => {} }) {
  let busy = false
  return async function runtimeSignIn (notice) {
    if (!notice || !notice.device_id || busy) return null
    busy = true
    try {
      const status = agent ? await agent.status().catch(() => null) : null
      const here = Boolean(status && status.deviceId && String(status.deviceId) === String(notice.device_id))
      if (here) {
        const target = `Opens a terminal window to sign in ${String(notice.runtime || '').slice(0, 40)}`
        try {
          await agent.signIn({ runtime: notice.runtime, profile: notice.profile, onResult: (outcome) => record({ tool: 'sign_in_agent', target, ok: outcome.ok === true }) })
          return { via: 'local', opened: false }
        } catch {
          record({ tool: 'sign_in_agent', target, ok: false })
          // Couldn't open here (no terminal, setup running…): the sign-in
          // page says what to do next.
          openInApp(signInPageUrl(notice.device_id, null))
          return { via: 'web', opened: true }
        }
      }
      const answer = await Promise.resolve(feed.runtimeLogin(notice.device_id, { runtime: notice.runtime, profile: notice.profile })).catch(() => null)
      openInApp(signInPageUrl(notice.device_id, answer))
      return { via: 'web', opened: true }
    } finally {
      busy = false
    }
  }
}

module.exports = { createRuntimeSignIn, signInPageUrl }
