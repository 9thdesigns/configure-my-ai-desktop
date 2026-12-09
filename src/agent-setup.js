'use strict'

// "Set up this computer", started from somewhere other than the page in this
// window. Two ways in, both from the web (the Rails app's desktop agent
// setup):
//
//   a deep link   configuremyai://setup-computer?setup_token=<token>
//                 The web's one-click button opens it. The token is single
//                 use and short lived; it is traded for a pairing code at
//                 POST /desktop/agent_setup/redeem, which needs no session.
//   a handoff     GET /desktop/agent_setup.json says handoff_pending when
//                 the signed-in user clicked the web's button in the last
//                 half hour. Asked at launch and when the window is focused;
//                 the pairing code then comes from POST
//                 /devices/desktop-pairing with the app's own session.
//
// Either way nothing is installed before the user allows it on this
// computer's approval card: a link is something any web page or email can
// hand the OS, so on its own it only ever asks. The card comes first, the
// token is spent only after Allow, and a refusal is remembered for that
// handoff so focusing the window does not ask again.
//
// Pure where it can be, with the transport, the card and the installer
// injected (test/agent-setup.test.js). The token is never logged.

const PROTOCOL = 'configuremyai'
const LINK_HOST = 'setup-computer'
// A token as a server mints them: URL-safe, no spaces, a sane length.
const TOKEN = /^[A-Za-z0-9._~=-]{16,512}$/
const SETUP_PATH = '/desktop/agent_setup.json'
const REDEEM_PATH = '/desktop/agent_setup/redeem'
const PAIRING_PATH = '/devices/desktop-pairing'
const DEVICES_PATH = '/devices?tab=local'
// The window is focused often; the server is asked this often at most.
const HANDOFF_CHECK_GAP_MS = 60 * 1000

// The token from a setup link, or null for anything that is not exactly one:
// another scheme or host, a path, a port, credentials, a fragment, a second
// parameter, a token that does not look like one.
function parseSetupLink (value) {
  if (typeof value !== 'string' || value.length > 1024) return null
  let url
  try { url = new URL(value) } catch { return null }
  if (url.protocol !== `${PROTOCOL}:` || url.hostname !== LINK_HOST) return null
  if (url.port || url.username || url.password || url.hash) return null
  if (url.pathname !== '' && url.pathname !== '/') return null
  const keys = [...url.searchParams.keys()]
  if (keys.length !== 1 || keys[0] !== 'setup_token') return null
  const token = url.searchParams.get('setup_token')
  return TOKEN.test(token) ? token : null
}

// The first setup link among a process's arguments (Windows and Linux hand
// the link to the app as an argument).
function setupLinkIn (argv) {
  for (const arg of Array.isArray(argv) ? argv : []) {
    if (typeof arg === 'string' && arg.startsWith(`${PROTOCOL}://`)) return arg
  }
  return null
}

// A link for the log: never the token.
function redactLink (value) {
  return parseSetupLink(value) ? `${PROTOCOL}://${LINK_HOST}?setup_token=…` : `${PROTOCOL}:// (not a setup link)`
}

function createAgentSetup ({
  request,
  installer,
  confirm,
  card,
  platform = process.platform,
  onProgress = () => {},
  onDone = () => {},
  onError = () => {},
  now = Date.now,
  log = () => {},
} = {}) {
  let running = false
  let lastCheck = 0
  const refused = new Set()

  // Ask, get a code, install. `getCode` runs only after Allow.
  async function run (source, getCode) {
    if (running) return { ok: false, busy: true }
    running = true
    try {
      const before = await installer.status()
      if (!before.supported) throw new Error(before.message)
      if (before.busy) return { ok: false, busy: true }
      if (!(await confirm(card))) return { ok: false, cancelled: true }
      const code = await getCode()
      const status = await installer.install({ code, progress: onProgress })
      log(`${source}: this computer is set up`)
      onDone(status)
      return { ok: true, status }
    } catch (error) {
      const message = String((error && error.message) || error).slice(0, 400)
      log(`${source}: ${message}`)
      onError(message)
      return { ok: false, error: message }
    } finally {
      running = false
    }
  }

  // configuremyai://setup-computer?setup_token=…
  function handleLink (value) {
    const token = parseSetupLink(value)
    if (!token) {
      log(`ignored ${redactLink(value)}`)
      return Promise.resolve({ ok: false, ignored: true })
    }
    return run('setup link', async () => {
      const res = await request({ method: 'POST', path: REDEEM_PATH, body: { setup_token: token } })
      if (res.status === 201 && res.json && typeof res.json.code === 'string') return res.json.code
      if (res.status === 422) throw new Error('That setup link has expired or was already used. Choose “Set up this computer” on the website again.')
      if (res.status === 429) throw new Error('Too many tries. Wait a few minutes, then choose “Set up this computer” on the website again.')
      throw new Error('Couldn’t reach Configure My AI to finish setting up. Check your internet connection and try again.')
    })
  }

  // The web said "set up this computer" for the account signed in here.
  async function checkHandoff () {
    if (running || now() - lastCheck < HANDOFF_CHECK_GAP_MS) return { ok: false, skipped: true }
    lastCheck = now()
    const res = await request({ method: 'GET', path: SETUP_PATH }).catch(() => ({ status: 0 }))
    const answer = res.status === 200 && res.json && typeof res.json === 'object' ? res.json : null
    if (!answer || answer.handoff_pending !== true) return { ok: false, pending: false }
    if (Array.isArray(answer.supported_platforms) && !answer.supported_platforms.includes(platform)) return { ok: false, pending: false }
    // Refused once on the card: that handoff is not asked about again…
    const key = String(answer.handoff_expires_at || 'pending')
    if (refused.has(key)) return { ok: false, pending: true, refused: true }
    const result = await run('web handoff', async () => {
      const pairing = await request({ method: 'POST', path: PAIRING_PATH, body: {}, csrfToken: typeof answer.csrf_token === 'string' ? answer.csrf_token : undefined })
      if (pairing.status === 200 && pairing.json && typeof pairing.json.code === 'string') return pairing.json.code
      throw new Error('Couldn’t get a pairing code. Open Devices in Configure My AI and choose “Set up this computer”.')
    })
    // …and one that failed is retried from the Devices page, not on every focus.
    if (result.cancelled || result.error) refused.add(key)
    return result
  }

  return { handleLink, checkHandoff, isRunning: () => running }
}

module.exports = { createAgentSetup, parseSetupLink, setupLinkIn, redactLink, PROTOCOL, SETUP_PATH, REDEEM_PATH, PAIRING_PATH, DEVICES_PATH }
