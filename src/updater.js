// In-app auto-update.
//
// electron-updater checks the GitHub release channel (the latest-mac.yml,
// latest.yml and latest-linux.yml the release workflow publishes), downloads a
// newer build in the background, and — when it's ready — this shows a modal
// offering to restart into it. "Restart Now" calls quitAndInstall, so the user
// updates without re-downloading the installer by hand. On Linux an AppImage
// replaces itself in place, and a pacman install (Omarchy/Arch) runs
// `pacman -U` on the new package behind the system's polkit password prompt. A menu item ("Check for Updates…") routes
// here too for an on-demand check.
//
// Only packaged, Developer ID-signed builds can self-update on macOS, so
// everything no-ops in development and fails quietly if the updater can't
// load. Background checks never surface an error dialog; a user-initiated
// check does, so a deliberate click is never met with silence.

const { app, dialog } = require('electron')

let updater = null // null = not yet loaded, false = unavailable
let wired = false
let checking = false
let interactive = false // the in-flight check was user-initiated
let restartPromptOpen = false // guard against stacking two restart prompts

// What the site's account menu shows (src/preload.js exposes getStatus over
// IPC). One of: idle (nothing known yet), checking, downloading, ready (a
// build is downloaded and installs on quit/restart), none (checked, already
// on the latest), error, unsupported (unpackaged build, or the updater could
// not load). `version` is the newer build's, when one is known. 'ready' is
// sticky: the downloaded build stays installable whatever a later check's
// network trouble says.
const status = { state: 'idle', version: null }

function setStatus (state, version) {
  if (status.state === 'ready' && state !== 'ready') return
  status.state = state
  status.version = version || (state === 'ready' ? status.version : null)
}

// Whether `version` is a newer build than `current` ("0.9.12" style, an
// optional leading v and pre-release tag ignored). An unknown version counts
// as newer, so a missing number never hides a real update.
function isNewer (version, current) {
  const parts = (v) => String(v || '').replace(/^v/, '').split(/[-+]/)[0].split('.').map((n) => parseInt(n, 10) || 0)
  if (!version || !current) return true
  const a = parts(version)
  const b = parts(current)
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) > (b[i] || 0)
  }
  return false
}

function box (getWindow, options) {
  const win = getWindow && getWindow()
  return (win ? dialog.showMessageBox(win, options) : dialog.showMessageBox(options))
    .catch(() => ({}))
}

function load () {
  if (updater !== null) return updater
  try {
    updater = require('electron-updater').autoUpdater
    updater.autoDownload = true
    updater.autoInstallOnAppQuit = true
    updater.logger = null
  } catch {
    updater = false
  }
  return updater
}

function wire (getWindow) {
  if (wired || !updater) return
  wired = true

  updater.on('error', () => {
    setStatus('error')
    if (interactive) {
      interactive = false
      box(getWindow, {
        type: 'warning',
        buttons: ['OK'],
        title: 'Update Check Failed',
        message: 'Couldn’t check for updates.',
        detail: 'Please try again in a little while.',
      })
    }
    checking = false
  })

  updater.on('update-not-available', () => {
    setStatus('none')
    checking = false
    if (interactive) {
      interactive = false
      box(getWindow, {
        type: 'info',
        buttons: ['OK'],
        title: 'You’re Up to Date',
        message: 'Configure My AI is up to date.',
        detail: `You’re on version ${app.getVersion()}, the latest release.`,
      })
    }
  })

  updater.on('update-available', (info) => {
    setStatus('downloading', info && info.version)
    checking = false
    // The build downloads in the background (autoDownload). Only acknowledge
    // for a manual check, so an on-demand click isn't silent while it fetches.
    if (interactive) {
      interactive = false
      box(getWindow, {
        type: 'info',
        buttons: ['OK'],
        title: 'Update Available',
        message: 'A new version is downloading.',
        detail: 'You’ll be prompted to restart as soon as it’s ready.',
      })
    }
  })

  // Fires when a download completes, and again on every later check that
  // finds the same build already sitting in the cache — which is what makes
  // the prompt recur. "Later" used to mean never (a one-shot version guard),
  // and an app that is never quit then stayed silently stale for weeks. Now
  // "Later" means later: the next background check (every 4 hours) offers
  // the restart again. Still a choice, never a rug-pull — unsaved work is
  // the user's, and quitting on their behalf is how it gets lost. The hard
  // floor for builds too old to serve lives on the server
  // (MINIMUM_DESKTOP_APP_VERSION in the main repo, MobileVersionCheck),
  // which blocks every page with a quit-and-reopen screen — and because
  // autoInstallOnAppQuit is set, that quit IS the update.
  updater.on('update-downloaded', (info) => {
    // A cached download of the build already running (or an older one) is
    // not an update: no "Update Ready", and the page hears "up to date".
    if (info && info.version && !isNewer(info.version, app.getVersion())) {
      checking = false
      interactive = false
      if (status.state !== 'ready') setStatus('none')
      return
    }
    status.state = 'ready' // directly: 'ready' is the one state setStatus won't leave
    status.version = (info && info.version) || status.version
    checking = false
    interactive = false
    if (restartPromptOpen) return
    restartPromptOpen = true
    const version = info && info.version
    box(getWindow, {
      type: 'info',
      buttons: ['Restart Now', 'Later'],
      defaultId: 0,
      cancelId: 1,
      title: 'Update Ready',
      message: 'A new version of Configure My AI is ready.',
      detail: `Version ${version || ''} has been downloaded. Restart to install it — it only takes a moment.`.replace('  ', ' '),
    }).then((res) => {
      restartPromptOpen = false
      if (res && res.response === 0) {
        // Defer so the dialog fully closes before the app quits.
        setImmediate(() => updater.quitAndInstall())
      }
    })
  })
}

function runCheck () {
  if (checking) return
  checking = true
  setStatus('checking')
  Promise.resolve(updater.checkForUpdates()).catch(() => { checking = false; setStatus('error') })
}

// Background: quiet periodic checks; the modal only appears once a build is
// downloaded and ready to install.
function initAutoUpdates ({ getWindow } = {}) {
  if (!app.isPackaged || !load()) return
  wire(getWindow)
  runCheck()
  setInterval(runCheck, 4 * 60 * 60 * 1000)
}

// Menu-triggered. Gives feedback either way (up to date / downloading /
// couldn't check), and in an unpackaged or unsupported build says so plainly
// rather than doing nothing.
function checkForUpdates ({ getWindow } = {}) {
  if (!app.isPackaged || !load()) {
    box(getWindow, {
      type: 'info',
      buttons: ['OK'],
      title: 'Updates',
      message: 'Automatic updates aren’t available in this build.',
      detail: 'Install a released version from configuremyai.com/download to get in-app updates.',
    })
    return
  }
  wire(getWindow)
  interactive = true
  runCheck()
}

// The renderer's side of the account-menu updater (cfa:update-* in main.js).
// A quiet check: no dialogs on "up to date" or failure — the page renders the
// outcome from getStatus() — but a download that completes still raises the
// native Update Ready prompt, which is the louder and longer-lived affordance.
function checkQuietly ({ getWindow } = {}) {
  if (!app.isPackaged || !load()) {
    setStatus('unsupported')
    return
  }
  wire(getWindow)
  runCheck()
}

function getStatus () {
  if (!app.isPackaged || load() === false) setStatus('unsupported')
  return { state: status.state, version: status.version, appVersion: app.getVersion() }
}

// Restart into the downloaded build, from the page's "Restart to update".
// Deferred a tick for the same reason the dialog path defers: let the click's
// event loop turn finish before the app tears itself down.
function installNow () {
  if (!load() || status.state !== 'ready') return false
  setImmediate(() => updater.quitAndInstall())
  return true
}

module.exports = { initAutoUpdates, checkForUpdates, checkQuietly, getStatus, installNow, isNewer }
