// The renderer side of the shell.
//
// The site's native bridge (app/javascript/turbo/bridge.js in the main repo)
// no-ops when neither window.webkit nor the Android interface exists, which is
// exactly the situation here: the desktop app IS the web app, and needs no
// channel to itself. The one native feature the page can reach is the
// updater, below; everything else stays unexposed on purpose.
//
// What this file also owns is the window's drag strip, further below.

const { contextBridge, ipcRenderer } = require('electron')

const info = ipcRenderer.sendSync('cfa:window-info')

// ---------------------------------------------------------------------------
// window.cmaiDesktop — the account menu's updater
// ---------------------------------------------------------------------------
//
// The site's left-rail account menu shows the desktop build and a
// check-for-updates / restart-to-update action (desktop_update Stimulus
// controller in the main repo). Exposed only to our own origin: the app
// window can sit on an OAuth provider's page mid-round-trip, and the preload
// runs there too, but a provider's page gets no bridge. The main process
// checks the sender's frame again on every call (cfa:update-* in main.js),
// so this gate is a courtesy, not the lock.

function onAppOrigin () {
  if (!info || !info.appHost) return false
  if (location.protocol !== 'https:') return false
  return location.hostname === info.appHost || location.hostname.endsWith(`.${info.appHost}`)
}

let widgetCommandHandler = null
let agentProgressHandler = null
let runtimeLoginHandler = null

const runtimeLogin = (opts) => ipcRenderer.invoke('cfa:agent-runtime-login', {
  runtime: String((opts && opts.runtime) || ''),
  profile: String((opts && opts.profile) || ''),
})

if (info && info.chromeless && onAppOrigin()) {
  contextBridge.exposeInMainWorld('cmaiDesktop', {
    version: info.version,
    platform: info.platform,
    updates: {
      status: () => ipcRenderer.invoke('cfa:update-status'),
      check: () => ipcRenderer.invoke('cfa:update-check'),
      install: () => ipcRenderer.invoke('cfa:update-install'),
    },
    // The WEB-deploy refresh (the site's lib/app_version.js feature-detects
    // these, so a Rails deploy never waits on a shell release; older shells
    // fall back to location.reload()). reloadForWebUpdate clears the HTTP
    // cache and service workers ONLY — never localStorage, IndexedDB or
    // cookies, where drafts and the session live — then reloads the current
    // url. relaunch is the page's "Restart required" card; main checks the
    // sender's frame again on both (cfa:web-refresh / cfa:relaunch), same
    // as the updater calls above.
    reloadForWebUpdate: () => ipcRenderer.invoke('cfa:web-refresh'),
    relaunch: () => ipcRenderer.invoke('cfa:relaunch'),
    // Live voice chat (the site's voice_chat_controller.js): request() asks
    // the OS for the microphone first → { granted, status }; openSettings()
    // opens the OS microphone pane (main: cfa:mic-request / cfa:mic-settings,
    // src/microphone.js).
    microphone: {
      request: () => ipcRenderer.invoke('cfa:mic-request'),
      openSettings: () => ipcRenderer.invoke('cfa:mic-settings'),
    },
    // "Take a screenshot" in the composer's "+" menu (the site's
    // pill_composer): { data (base64), name, type } or null. Main asks the
    // "Let Manager see your screen" switch and the OS permission first
    // (cfa:capture-screen, src/app-screenshot.js); nothing is captured
    // silently.
    captureScreen: () => ipcRenderer.invoke('cfa:capture-screen'),
    // The window's own chrome in the page's colours: { background, symbol }
    // as "#rrggbb" — the band behind the Windows / Linux caption buttons and
    // the window background (the site's desktop_chrome_controller; main
    // validates them, src/window-chrome.js).
    setChromeColors: (colors) => ipcRenderer.invoke('cfa:chrome-colors', colors),
    // The dock badge: bot alerts that arrived while the window was hidden
    // (the site's bot_alerts_controller; 0 clears it). main clamps the number
    // and checks the sender's frame, src/badge.js.
    setBadge: (n) => ipcRenderer.send('cfa:set-badge', Number(n) || 0),
    // The menu bar item and the desktop widget (src/tray.js). publish(state)
    // hands main the same object GET /desktop/widget.json returns — call it
    // whenever the needs-you count, the focus or the seats change; main
    // checks the sender's frame and validates the shape (widget-state.js).
    // onCommand(fn) registers the page's handler for what the tray asks of
    // it, e.g. { type: 'open-bot', bot_id } — a Turbo visit to that bot;
    // without a handler main falls back to loading the bot's URL.
    widget: {
      publish: (state) => ipcRenderer.send('cfa:widget-publish', state),
      onCommand: (fn) => { widgetCommandHandler = typeof fn === 'function' ? fn : null },
    },
    // Local computer tools on / off: the site's account menu switch (its
    // desktop_local_tools controller). get() and set(on) both answer
    // { enabled } — or null when this build runs no local tools or the
    // page is not on the app's origin (main checks the sender's frame).
    // The same setting as the Computer menu and the Local Computer Access
    // window, kept across restarts.
    localTools: {
      get: () => ipcRenderer.invoke('cfa:local-tools-get'),
      set: (on) => ipcRenderer.invoke('cfa:local-tools-set', on === true),
    },
    // "App icon: your Manager" — the Dock / taskbar icon wears the Manager's
    // face (src/app-icon.js). The site's account menu switch: get() and
    // set(on) answer { enabled }, or null when not on our origin.
    appIcon: {
      get: () => ipcRenderer.invoke('cfa:app-icon-get'),
      set: (on) => ipcRenderer.invoke('cfa:app-icon-set', on === true),
    },
    // "Set up this computer" — cma-agent installed, paired and kept running
    // without a terminal (src/agent-installer.js). status() answers
    // { supported, installed, paired, running, version, deviceId, … };
    // install({ code }) and pair({ code }) take a pairing code from the
    // server, ask on this computer's approval card, and answer { ok, status }
    // or { ok: false, error }; uninstall() likewise. onProgress(fn) hears
    // each step as a sentence. runtimeLogin({ runtime, profile }) opens a
    // terminal window on that coding CLI's own sign-in ('claude_code',
    // 'codex', 'cursor', 'grok'; profile is the login's slug, or omitted for
    // the one unnamed work runs on) and answers { ok, runtime, profile } as
    // soon as the window is open; onRuntimeLogin(fn) then hears
    // { runtime, profile, ok } when the sign-in ends. Feature-detect both:
    // older shells have neither. addRepo() opens the native folder picker
    // and shares the picked folder with the companion (cma-agent repos:add):
    // { ok, path, name }, { ok: false, cancelled: true } or { ok: false,
    // error }. null when the page is not on our origin.
    agent: {
      status: () => ipcRenderer.invoke('cfa:agent-status'),
      install: (opts) => ipcRenderer.invoke('cfa:agent-install', { code: String((opts && opts.code) || '') }),
      pair: (opts) => ipcRenderer.invoke('cfa:agent-pair', { code: String((opts && opts.code) || '') }),
      uninstall: () => ipcRenderer.invoke('cfa:agent-uninstall'),
      runtimeLogin,
      // The same call under the name the Devices page was first given.
      signIn: runtimeLogin,
      // No arguments, and none are passed on: the folder comes from the
      // native picker main opens, never from the page.
      addRepo: () => ipcRenderer.invoke('cfa:agent-add-repo'),
      onRuntimeLogin: (fn) => { runtimeLoginHandler = typeof fn === 'function' ? fn : null },
      onProgress: (fn) => { agentProgressHandler = typeof fn === 'function' ? fn : null },
    },
  })

  ipcRenderer.on('cfa:agent-progress', (_event, text) => {
    if (agentProgressHandler) { try { agentProgressHandler(String(text)) } catch {} }
  })

  ipcRenderer.on('cfa:agent-login-result', (_event, outcome) => {
    if (!runtimeLoginHandler || !outcome) return
    try {
      runtimeLoginHandler({ runtime: String(outcome.runtime), profile: outcome.profile ? String(outcome.profile) : null, ok: outcome.ok === true })
    } catch {}
  })

  ipcRenderer.on('cfa:widget-command', (_event, command) => {
    if (widgetCommandHandler) {
      try {
        widgetCommandHandler(command)
        return
      } catch {}
    }
    ipcRenderer.send('cfa:widget-command-unhandled', command)
  })
}

// ---------------------------------------------------------------------------
// The drag strip
// ---------------------------------------------------------------------------
//
// The app window has no title bar — hiddenInset on macOS, a Window Controls
// Overlay on Windows and floating Linux desktops, no frame at all under a
// tiling WM like Omarchy's Hyprland — which leaves the OS nothing to drag it by. Only the
// page can say where the window may be dragged from, by marking an element
// `-webkit-app-region: drag`, and until now neither the shell nor the site
// marked anything at all: the window moved only where macOS happened to leave
// a sliver of its hidden title bar exposed, and not at all on Windows.
//
// So the shell draws the strip itself, on every page it shows — the site's
// screens, a provider's sign-in page during an OAuth round trip, the bundled
// offline page. It is transparent and exactly as tall as the room the site
// reserves at the top of the page (body.is-desktop-app in the Rails app), so it
// covers chrome rather than content, and it is re-attached as the last child
// of <body> after every navigation: a draggable region is resolved in paint
// order, so a strip that any overlay can stack on top of is a strip that
// stops working as soon as a modal opens.
//
// Windows that keep a native frame — the OAuth popups — get none of this;
// `chromeless` is false there and the OS handles dragging itself.
//
// Alongside the strip, <html> is stamped with data-desktop-captions: which side
// of the strip the OS paints its window buttons on ('left' for the macOS
// traffic lights, 'right' for a Window Controls Overlay, 'none' under a tiling
// WM). The server can tell the OS from the user agent but not the window
// manager, so this is how the site's top bar knows to keep clear of the buttons
// on GNOME and to use the whole strip on Omarchy.
//
// And data-desktop-vibrancy="sidebar" on macOS, where the window has the OS
// sidebar material behind it: the site makes its left column translucent so
// the material shows (desktop.css in the Rails app). Absent elsewhere, where
// the sidebar stays a solid colour.
//
// And data-desktop-fullscreen, present only while the window is full screen:
// macOS hides the traffic lights there, so the top bar stops keeping room for
// them. The state at load comes with the window info; main sends every change
// after that (cfa:fullscreen).

const DRAG_STRIP_ID = 'cfa-desktop-drag-strip'
const DRAG_STYLE_ID = 'cfa-desktop-drag-style'

function dragStripCss (height) {
  return `
    #${DRAG_STRIP_ID} {
      position: fixed;
      top: 0;
      left: 0;
      right: 0;
      height: ${height}px;
      z-index: 2147483647;
      background: transparent;
      -webkit-app-region: drag;
      -webkit-user-select: none;
      user-select: none;
    }

    /* The window controls are painted by the OS over the page, so nothing here
       has to leave room for them. Anything ever placed inside the strip stays
       clickable. */
    #${DRAG_STRIP_ID} * { -webkit-app-region: no-drag; }
  `
}

function installDragStrip (height, captions, fullscreenAtLoad, vibrancy) {
  let bodyObserver = null
  let lastPointerDown = 0
  let fullscreen = Boolean(fullscreenAtLoad)

  const ensureStyle = () => {
    const root = document.head || document.documentElement
    if (!root || document.getElementById(DRAG_STYLE_ID)) return
    const style = document.createElement('style')
    style.id = DRAG_STYLE_ID
    style.textContent = dragStripCss(height)
    root.appendChild(style)
  }

  const ensureStrip = () => {
    const body = document.body
    if (!body) return
    // A page that draws its own title bar (the Rails app shell's
    // .desktop-titlebar, with Back / Forward and the page's top-bar controls
    // in and under it) is already the window's handle. A full-width strip at
    // the top of the stack over it is what made those controls unreachable
    // while the page's stylesheet was loading, or whenever it was stale: so
    // on such a page there is no strip at all.
    if (typeof body.querySelector === 'function' && body.querySelector('.desktop-titlebar')) {
      const stale = document.getElementById(DRAG_STRIP_ID)
      if (stale && stale.isConnected && typeof stale.remove === 'function') stale.remove()
      return
    }

    const strip = document.getElementById(DRAG_STRIP_ID) || document.createElement('div')
    strip.id = DRAG_STRIP_ID
    strip.setAttribute('aria-hidden', 'true')

    // A page with no strip at all has nothing to interrupt: put it in.
    if (!strip.isConnected) {
      body.appendChild(strip)
      return
    }

    // Beyond that the strip wants to be the LAST child. Two elements that both
    // reach the top of the stack are separated by document order, so a strip
    // that stays put while the page appends over it is a strip that a toast or
    // a modal can eventually stack above. Re-appending something already last
    // is a no-op, which is also what keeps the observer below from looping.
    //
    // Except mid-drag: moving the element re-enters layout, and re-entering
    // layout under the cursor is how a drag already in flight gets cancelled.
    // A press anywhere buys a second of stillness — a timestamp rather than a
    // flag, so a press whose release the page never sees (the window server
    // swallows it once it takes over the drag) cannot wedge this off for good.
    if (Date.now() - lastPointerDown < 1000) return
    if (body.lastElementChild !== strip) body.appendChild(strip)
  }

  const ensureCaptions = () => {
    const root = document.documentElement
    if (captions && root && root.dataset.desktopCaptions !== captions) {
      root.dataset.desktopCaptions = captions
    }
  }

  const ensureVibrancy = () => {
    const root = document.documentElement
    if (vibrancy && root && root.dataset.desktopVibrancy !== 'sidebar') root.dataset.desktopVibrancy = 'sidebar'
  }

  const ensureFullscreen = () => {
    const root = document.documentElement
    if (!root) return
    if (fullscreen && root.dataset.desktopFullscreen !== '1') root.dataset.desktopFullscreen = '1'
    if (!fullscreen && 'desktopFullscreen' in root.dataset) delete root.dataset.desktopFullscreen
  }

  const ensure = () => {
    ensureCaptions()
    ensureVibrancy()
    ensureFullscreen()
    ensureStyle()
    ensureStrip()
    // <body> is a different element after a Turbo visit; the observer follows it.
    if (document.body && bodyObserver) {
      bodyObserver.disconnect()
      bodyObserver.observe(document.body, { childList: true })
    }
  }

  const start = () => {
    if (typeof MutationObserver === 'function') {
      bodyObserver = new MutationObserver(ensure)
      // A replaced <body> is a childList change on <html>.
      new MutationObserver(ensure).observe(document.documentElement, { childList: true })
    }
    ensure()
  }

  for (const event of ['pointerdown', 'mousedown']) {
    window.addEventListener(event, () => { lastPointerDown = Date.now() }, true)
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start, { once: true })
  } else {
    start()
  }

  // Belt and braces for what a MutationObserver does not see as a change: a
  // restored back/forward entry, and Turbo's own render events.
  for (const event of ['pageshow', 'turbo:load', 'turbo:render']) {
    window.addEventListener(event, ensure)
  }

  ipcRenderer.on('cfa:fullscreen', (_event, on) => {
    fullscreen = Boolean(on)
    ensureFullscreen()
  })
}

if (info && info.chromeless) installDragStrip(info.titleBarHeight, info.captions, info.fullscreen, info.vibrancy)
