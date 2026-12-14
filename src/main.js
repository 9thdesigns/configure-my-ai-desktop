// Configure My AI for desktop (macOS, Windows + Linux/Omarchy) — the Electron
// main process.
//
// A deliberately thin shell: every screen is https://configuremyai.com
// rendered in the bundled Chromium — the same model as the Claude, Slack and
// Grok Bot desktop apps. Product logic stays in the Rails app; the only jobs
// here are windowing, the menu bar, keeping foreign links out of the app
// window, surviving offline, and auto-update. The code is shared across
// platforms; the few OS differences (window chrome, quit-on-close, Wayland)
// are branched inline.
//
// The Rails app decides its layout by user agent (app/helpers/mobile_helper.rb
// in the main repo): only a UA carrying "Turbo Native" gets the phone chrome.
// This shell never sends that marker, so it renders the full desktop UI —
// which on a laptop or desktop is the point.

const { app, BrowserWindow, clipboard, dialog, globalShortcut, ipcMain, Menu, nativeImage, nativeTheme, net, powerMonitor, session, shell, systemPreferences } = require('electron')
const path = require('node:path')
const fs = require('node:fs')
const { installMenu } = require('./menu')
const windowState = require('./window-state')
const updater = require('./updater')

const { APP_HOST, APP_URL, START_URL, parseUrl, isAppUrl, isAuthUrl, opensInAppWindow } = require('./url-policy')
const { webRefreshClearOptions, senderAllowed } = require('./web-refresh')
const { defaultColors, colorsFromPage, overlayOptions, hasVibrancy, vibrancyOptions } = require('./window-chrome')
const { createAppBadge } = require('./badge')
const { createOverlaySetter } = require('./badge-overlay')
const { createPrefs } = require('./prefs')
const { createTray } = require('./tray')
const { createWidgetStore, createWidgetFeed, electronRequest, electronStream } = require('./widget-feed')
const { createAvatarCssCache, electronFetchText } = require('./avatar-css')
const { sanitizeChatTokens, validChatCssUrl } = require('./chat-tokens')
const { validId, botById } = require('./widget-state')
const { createWidgetController } = require('./widget-window')
const { afterSwitch } = require('./workspaces')
const { createIslandController } = require('./island-window')
const { createRuntimeSignIn } = require('./runtime-sign-in')
const { createElectronLogoCache } = require('./workspace-logos')
const { createCable, electronCookieHeader } = require('./widget-cable')
const { installNativeFeel } = require('./native-feel')
const { initLocalTools } = require('./local-tools-main')
const { createAppIconController, createElectronRenderer, createElectronApplier } = require('./app-icon')
const { createAgentInstaller } = require('./agent-installer')
const { createAudioFetcher } = require('./voice-memo-audio')
const { createLinkPreviewFetcher } = require('./link-preview-fetch')
const { createComposerMenuFetcher } = require('./composer-menu')
const { createNoticeActions } = require('./provider-notice')
const { conversationFrom } = require('./widget-chat')
const { createAgentSetup, setupLinkIn, PROTOCOL: SETUP_PROTOCOL, DEVICES_PATH } = require('./agent-setup')
const { createElectronScreenShare, openScreenSettings } = require('./screen-share-main')
const { createAppScreenshot } = require('./app-screenshot')
const { createAreaSelect } = require('./area-select')
const { createHaptics } = require('./haptics')
const { createAmbient } = require('./ambient')
const { createRecorder, FOLDER: RECORDINGS_FOLDER, recordingPermission } = require('./recorder')
const { createMicrophone } = require('./microphone')

// Height of the strip at the top of the window that the user drags it by, and
// of the Windows caption-button overlay drawn into it. The page reserves this
// much room at its top (body.is-desktop-app in the Rails app) and the preload
// marks it draggable, so the two have to agree; this is the one place it is
// written down.
const TITLEBAR_HEIGHT = 40

let mainWindow = null
let isQuitting = false

// The menu bar item and the widget state behind it (src/tray.js,
// src/widget-feed.js). The store is fed by the page (cmaiDesktop.widget.
// publish) and by main's own fetch of /desktop/widget.json; prefs are the
// shell's own switches (src/prefs.js). Created once the app is ready.
let prefs = null
let widgetStore = null
// The app icon's badge: the active workspace's Tasks count (src/badge.js),
// with the Windows taskbar overlay (src/badge-overlay.js).
const appBadge = createAppBadge({
  app,
  setOverlay: createOverlaySetter({ platform: process.platform, nativeImage, getWindow: () => mainWindow }),
})
let widgetFeed = null
let trayHandle = null
let widget = null
let island = null
let localAccess = null
let appIcon = null
let appIconApplier = null
let agentInstaller = null
let agentSetup = null
// A setup link that arrived before the app was ready to act on it.
let pendingSetupLink = null
let recorder = null
let cable = null

// The windows drawn without a native title bar — the app's own, but not the
// OAuth popups, which keep a standard frame. Only these need the page to
// donate a draggable strip, and the preload asks before installing one.
const chromelessWindows = new WeakSet()

// Anything not ours and not an auth hop leaves the app. Only web URLs are
// handed to the OS — shell.openExternal with an arbitrary scheme is how a
// page launches things it shouldn't.
function openExternally (value) {
  const url = parseUrl(value)
  if (!url) return
  if (url.protocol === 'https:' || url.protocol === 'http:') {
    shell.openExternal(url.toString())
  }
}

// A link in the island's or quick chat's bubbles (chat-markdown.js keeps
// only http(s) and mailto) or a message's attachment: to the OS.
function openChatLink (value) {
  const url = parseUrl(value)
  if (!url) return
  if (url.protocol === 'mailto:') shell.openExternal(url.toString())
  else openExternally(url.toString())
}

// Identify this window to the server as the desktop app. The Rails app keys
// its desktop-only signed-out experience — no marketing chrome, and
// email/password sign-in only (no OAuth buttons, which a desktop webview
// can't complete) — on this exact token (MobileHelper::DESKTOP_MARKER). It is
// appended, leaving the genuine Chrome user agent intact; because the server
// strips the OAuth buttons for this UA, Google's embedded-webview block is
// never reached.
function tagUserAgent () {
  app.userAgentFallback = `${app.userAgentFallback} ConfigureMyAI-Desktop/${app.getVersion()}`
}

// A page of the app asked for as a new tab goes to the app's own window —
// the main one when it is open (an OAuth popup or a chat popout hands the
// visit back to it), else the window that asked — never a second window and
// never the OS browser (t699u).
function openInAppWindow (contents, url) {
  const main = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null
  const win = main || BrowserWindow.fromWebContents(contents)
  if (!win || win.isDestroyed()) return
  win.webContents.loadURL(url)
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
}

function applyNavigationPolicy (contents) {
  contents.setWindowOpenHandler(({ url, disposition }) => {
    if (opensInAppWindow(url, disposition)) {
      openInAppWindow(contents, url)
      return { action: 'deny' }
    }
    if (isAppUrl(url)) return { action: 'allow' }
    if (isAuthUrl(url)) {
      // OAuth popups get a plain, menu-less window sized like the ones the
      // providers design for.
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          width: 600,
          height: 720,
          autoHideMenuBar: true,
        },
      }
    }
    openExternally(url)
    return { action: 'deny' }
  })

  contents.on('will-navigate', (event, url) => {
    if (isAppUrl(url) || isAuthUrl(url)) return
    event.preventDefault()
    openExternally(url)
  })
}

function showOfflinePage (win) {
  win.loadFile(path.join(__dirname, 'offline.html'))
}

// Tiling Wayland/X11 window managers — Hyprland (what Omarchy runs), Sway, i3,
// niri, river. They tile, move and close windows from the keyboard and draw no
// title bars of their own, so a caption strip with minimise/maximise buttons is
// dead weight there (minimise has no meaning in Hyprland at all). Detected from
// the environment the compositor exports to every client it starts; the desktop
// name is the fallback for sessions started some other way.
const TILING_DESKTOPS = /\b(hyprland|sway|i3|niri|river|bspwm|qtile|awesome|dwm|xmonad)\b/i

function isTilingWindowManager () {
  if (process.platform !== 'linux') return false
  const env = process.env
  if (env.HYPRLAND_INSTANCE_SIGNATURE || env.SWAYSOCK || env.I3SOCK || env.NIRI_SOCKET) return true
  return TILING_DESKTOPS.test(`${env.XDG_CURRENT_DESKTOP || ''} ${env.XDG_SESSION_DESKTOP || ''} ${env.DESKTOP_SESSION || ''}`)
}

// Where the OS draws the window buttons over the page, which the site needs to
// know to keep its top bar clear of them (html[data-desktop-captions] in the
// Rails app's desktop.css):
//   'left'  — macOS traffic lights
//   'right' — Windows / Linux Window Controls Overlay
//   'none'  — a tiling WM (Omarchy): no buttons at all
function captionSide () {
  if (process.platform === 'darwin') return 'left'
  if (isTilingWindowManager()) return 'none'
  return 'right'
}

// Chromeless window chrome, per OS — a window with no title-bar strip but with
// working, native window controls, the way the Grok, Claude and Slack apps
// look. The mechanism differs by platform:
//   macOS   — 'hiddenInset' hides the strip and keeps the traffic lights
//             (close/minimise/zoom), nudged in from the corner.
//   Windows — 'hidden' plus a Window Controls Overlay, which paints the
//             minimise/maximise/close buttons over the top-right of the page so
//             the web content still reaches the top edge. Colours track the
//             window background so the caption area blends in.
//   Linux   — floating desktops (GNOME, KDE, …) get the same overlay as
//             Windows. Tiling WMs such as Hyprland (Omarchy) get a frameless
//             window: the compositor owns placement and has no buttons to show,
//             and a client-drawn title bar in a tile looks like a bug.
// On every OS but the tiling case the window is not frameless, so the top
// strip stays draggable; in the tiling case the strip still drags a floating
// window, and a tiled one is moved from the keyboard as usual.
function titleBarOptions () {
  if (process.platform === 'darwin') {
    return { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 14, y: 14 } }
  }
  if (isTilingWindowManager()) {
    return { frame: false }
  }
  return {
    titleBarStyle: 'hidden',
    // The overlay colour is the band the OS paints behind its own buttons, so
    // it has to match what the page shows in that band. It starts on the OS
    // theme's default (window-chrome.js) and the page corrects it as soon as
    // it has painted (cmaiDesktop.setChromeColors → cfa:chrome-colors below):
    // the right sidebar's tone when it is open, the page's when it is folded,
    // on whichever theme the page is on.
    titleBarOverlay: overlayOptions(defaultColors(nativeTheme.shouldUseDarkColors), TITLEBAR_HEIGHT),
  }
}

// Does this window have a Window Controls Overlay to recolour? macOS draws
// traffic lights on the page and a tiling WM draws nothing.
function hasTitleBarOverlay () {
  return process.platform !== 'darwin' && !isTilingWindowManager()
}

// Paint the window's own chrome: its background (seen while a page loads or
// a resize catches up) and, where there is one, the caption-button band.
function applyChromeColors (win, colors) {
  if (!win || win.isDestroyed()) return
  // A vibrant window stays transparent: its background IS the sidebar material.
  if (!hasVibrancy(process.platform)) win.setBackgroundColor(colors.background)
  if (hasTitleBarOverlay() && typeof win.setTitleBarOverlay === 'function') {
    try {
      win.setTitleBarOverlay(overlayOptions(colors, TITLEBAR_HEIGHT))
    } catch {
      // A window created without an overlay (older OS builds) has nothing to
      // recolour; the page's own strip still matches.
    }
  }
}

// Until the page has said, the chrome follows the OS theme; once it has, the
// page's answer stands (it knows its own theme, which may not be the OS's).
const pageColored = new WeakSet()

function createMainWindow () {
  const state = windowState.load()

  // Unpackaged runs (npm start) have no bundle icon, so Windows and Linux
  // would otherwise show Electron's default. The packaged app already carries
  // the platform icon; this path is not inside the asar, so it is skipped.
  // macOS ignores BrowserWindow.icon and uses the .icns from the .app.
  const iconPath = path.join(__dirname, '..', 'build', 'icon.png')

  mainWindow = new BrowserWindow({
    ...state.bounds,
    minWidth: 960,
    minHeight: 600,
    show: false,
    ...(fs.existsSync(iconPath) ? { icon: iconPath } : {}),
    // The page's colour, not white: a dark window flashed white on every load.
    backgroundColor: defaultColors(nativeTheme.shouldUseDarkColors).background,
    // macOS: the sidebar material behind a transparent window (window-chrome.js);
    // spread after the colour above so a vibrant window's transparent one wins.
    ...vibrancyOptions(process.platform),
    // Linux keeps the menu for its accelerators (Back/Forward, zoom, reload)
    // but not as a GTK bar across a chromeless window; Alt shows it.
    autoHideMenuBar: process.platform === 'linux',
    ...titleBarOptions(),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: true,
    },
  })

  if (state.isMaximized) mainWindow.maximize()
  chromelessWindows.add(mainWindow)

  // Full screen hides the macOS traffic lights, so the site's top bar can take
  // back the room it keeps for them at the left of the title strip (the Rails
  // app reads html[data-desktop-fullscreen], which the preload stamps). The
  // window-info reply carries the state at each page load; these carry every
  // change after it. Sent as the new state rather than read back, because
  // isFullScreen() can still report the old one while the animation runs.
  const sendFullscreen = (on) => {
    if (!mainWindow || mainWindow.isDestroyed()) return
    mainWindow.webContents.send('cfa:fullscreen', on)
  }
  // Back in the app after clicking "Set up this computer" on the web.
  mainWindow.on('focus', () => { agentSetup?.checkHandoff().catch(() => {}) })
  mainWindow.on('enter-full-screen', () => sendFullscreen(true))
  mainWindow.on('leave-full-screen', () => sendFullscreen(false))
  windowState.track(mainWindow)
  applyNavigationPolicy(mainWindow.webContents)

  // -3 is ERR_ABORTED — fired by ordinary in-page cancellations, not by being
  // offline. Everything else on the main frame gets the retry page.
  mainWindow.webContents.on('did-fail-load', (_event, code, _desc, _url, isMainFrame) => {
    if (isMainFrame && code !== -3) showOfflinePage(mainWindow)
  })

  mainWindow.once('ready-to-show', () => {
    mainWindow.show()
    appBadge.refresh() // a new taskbar button carries no overlay yet
  })
  mainWindow.on('closed', () => {
    mainWindow = null
    // The widget window keeps "all windows closed" from ever firing, so the
    // keep-running pref is applied here too: off, closing the app window
    // quits, widget and all.
    if (!isQuitting && prefs && !prefs.get().keepRunningInBackground) app.quit()
  })

  // Windows / Linux: a reopened window wears the Manager's face too, when on.
  if (appIcon && appIconApplier) appIconApplier.dress(mainWindow, appIcon.current())
  mainWindow.loadURL(START_URL)
  return mainWindow
}

// What the preload needs to know before the page paints: whether this window
// has a title bar of its own, and how tall the strip is if it does not. Sent
// synchronously because the answer decides what goes into the document, and
// asking after the first paint means a window that is briefly unmovable.
function registerIpc () {
  ipcMain.on('cfa:window-info', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    event.returnValue = {
      chromeless: Boolean(win && chromelessWindows.has(win)),
      titleBarHeight: TITLEBAR_HEIGHT,
      captions: captionSide(),
      // Whether this window is full screen as the page loads; changes after
      // that arrive as cfa:fullscreen (createMainWindow).
      fullscreen: Boolean(win && win.isFullScreen()),
      // Whether the OS draws the sidebar material behind this window (macOS):
      // the preload stamps html[data-desktop-vibrancy] and the page lets it show.
      vibrancy: Boolean(win && chromelessWindows.has(win) && hasVibrancy(process.platform)),
      platform: process.platform,
      version: app.getVersion(),
      appHost: APP_HOST,
    }
  })

  // The account menu's updater (the site's desktop_update Stimulus
  // controller, through window.cmaiDesktop in src/preload.js). Answered only
  // for frames on our own origin: the app window can legitimately sit on an
  // OAuth provider's page mid-round-trip, and a provider's page has no
  // business reading this app's update state, let alone restarting it.
  const fromAppFrame = (event) => {
    const url = (event.senderFrame && event.senderFrame.url) || event.sender.getURL()
    return senderAllowed(url)
  }

  // The page's colours for the window's own chrome (the site's
  // desktop_chrome_controller, through cmaiDesktop.setChromeColors). Same
  // origin gate as the rest; the colours are validated in window-chrome.js
  // before they reach the OS.
  ipcMain.handle('cfa:chrome-colors', (event, input) => {
    if (!fromAppFrame(event)) return false
    const colors = colorsFromPage(input)
    const win = BrowserWindow.fromWebContents(event.sender)
    if (!colors || !win) return false
    pageColored.add(win)
    applyChromeColors(win, colors)
    return true
  })

  // The page's unread badge (cmaiDesktop.setBadge). Same origin gate; the
  // count is clamped in badge.js, and shown only while the widget feed has
  // no Tasks count (an older site).
  ipcMain.on('cfa:set-badge', (event, n) => {
    if (!fromAppFrame(event)) return
    appBadge.fromPage(n)
  })

  // The widget state from the page (cmaiDesktop.widget.publish): the
  // focused bot, the needs-you count, the seats. Same origin gate; the shape
  // is rebuilt field by field in widget-state.js before it reaches the menu
  // bar, and anything that isn't a widget state is dropped.
  // fromAppFrame checks the frame is ours; avatar markup is kept only for our
  // own origin (the frame's URL goes along to the store).
  ipcMain.on('cfa:widget-publish', (event, input) => {
    if (!fromAppFrame(event) || !widgetStore) return
    widgetStore.apply(input, 'page', { origin: (event.senderFrame && event.senderFrame.url) || event.sender.getURL() })
  })

  // A widget command the page had no handler for (an older site, or a page
  // between loads): do it the slow way.
  ipcMain.on('cfa:widget-command-unhandled', (event, command) => {
    if (!fromAppFrame(event) || !command || command.type !== 'open-bot') return
    const id = validId(command.bot_id)
    const win = BrowserWindow.fromWebContents(event.sender)
    // The page it was sent for (a recents row, an action card), when it is
    // ours; else the bot's own.
    const url = typeof command.url === 'string' && isAppUrl(command.url) ? command.url : null
    if (id && win && win === mainWindow) win.loadURL(url || botById(widgetStore?.get(), id)?.url || botUrl(id))
  })

  // The OS theme changed: windows the page has not coloured yet follow it.
  nativeTheme.on('updated', () => {
    const colors = defaultColors(nativeTheme.shouldUseDarkColors)
    for (const win of BrowserWindow.getAllWindows()) {
      if (chromelessWindows.has(win) && !pageColored.has(win)) applyChromeColors(win, colors)
    }
  })

  ipcMain.handle('cfa:update-status', (event) => {
    if (!fromAppFrame(event)) return null
    return updater.getStatus()
  })

  ipcMain.handle('cfa:update-check', (event) => {
    if (!fromAppFrame(event)) return null
    updater.checkQuietly({ getWindow: () => mainWindow })
    return updater.getStatus()
  })

  ipcMain.handle('cfa:update-install', (event) => {
    if (!fromAppFrame(event)) return false
    return updater.installNow()
  })

  // Local computer tools on / off — the site's account menu switch, through
  // cmaiDesktop.localTools in src/preload.js. The same setting as the
  // Computer menu's "Allow Bots to Ask to Use This Computer" and the Local
  // Computer Access window (local-tools-settings.json in userData, so it
  // survives a restart). Same origin gate as the updater: a provider's page
  // mid-OAuth must not read or flip it. null when local tools are not
  // running in this build.
  ipcMain.handle('cfa:local-tools-get', (event) => {
    if (!fromAppFrame(event) || !localAccess) return null
    return { enabled: localAccess.isEnabled() }
  })
  ipcMain.handle('cfa:local-tools-set', (event, on) => {
    if (!fromAppFrame(event) || !localAccess) return null
    localAccess.setEnabled(on === true)
    syncLocalToolsMenuItem(localAccess.isEnabled())
    return { enabled: localAccess.isEnabled() }
  })

  // "App icon: your Manager" on / off — the site's account menu switch,
  // through cmaiDesktop.appIcon. Same origin gate. null before the widget
  // feed (and so the icon controller) has started.
  ipcMain.handle('cfa:app-icon-get', (event) => {
    if (!fromAppFrame(event) || !appIcon) return null
    return { enabled: appIcon.enabled() }
  })
  ipcMain.handle('cfa:app-icon-set', (event, on) => {
    if (!fromAppFrame(event) || !appIcon) return null
    return appIcon.set(on === true)
  })
  // "Set up this computer" (cmaiDesktop.agent in src/preload.js; the site's
  // desktop_agent Stimulus controller on Devices → Connect). Install, pair
  // and uninstall each ask on the local-tools approval card first, and are
  // written to its audit log; the page supplies a pairing code and nothing
  // else (src/agent-installer.js runs only its own fixed commands). Same
  // origin gate as the rest. Each answers { ok, status } or { ok: false,
  // error } with a sentence for the page.
  const agentCall = async (event, { tool, title, detail, target, allowLabel }, work) => {
    if (!fromAppFrame(event) || !agentInstaller) return null
    const before = await agentInstaller.status()
    if (!before.supported) return { ok: false, error: before.message, status: before }
    if (localAccess && !(await localAccess.confirm({ tool, title, detail, target, allowLabel }))) {
      return { ok: false, cancelled: true, error: 'Setup was cancelled on this computer.', status: before }
    }
    const progress = (text) => { if (!event.sender.isDestroyed()) event.sender.send('cfa:agent-progress', String(text)) }
    try {
      const status = await work(progress)
      localAccess?.recordResult({ tool, target, ok: true })
      return { ok: true, status }
    } catch (error) {
      localAccess?.recordResult({ tool, target, ok: false })
      console.warn(`[agent-installer] ${tool}: ${error.message}`)
      return { ok: false, error: String(error.message || error).slice(0, 400), status: await agentInstaller.status().catch(() => null) }
    }
  }
  ipcMain.handle('cfa:agent-status', async (event) => {
    if (!fromAppFrame(event) || !agentInstaller) return null
    return agentInstaller.status()
  })
  ipcMain.handle('cfa:agent-install', (event, input) => agentCall(event, SETUP_CARD, (progress) => agentInstaller.install({ code: input && input.code, progress })))
  ipcMain.handle('cfa:agent-pair', (event, input) => agentCall(event, {
    tool: 'install_agent',
    title: 'Pair this computer again?',
    detail: 'cma-agent on this computer will work for the account you are signed in to here.',
    target: 'Pairs ~/.configure-my-ai with this account and restarts cma-agent',
    allowLabel: 'Pair',
  }, (progress) => agentInstaller.pair({ code: input && input.code, progress })))
  ipcMain.handle('cfa:agent-uninstall', (event) => agentCall(event, {
    tool: 'uninstall_agent',
    title: 'Remove cma-agent from this computer?',
    detail: 'It stops taking work and no longer starts at login. Your coding CLIs and their sign-ins stay.',
    target: 'Stops cma-agent and removes it from ~/.configure-my-ai',
    allowLabel: 'Uninstall',
  }, () => agentInstaller.uninstall()))
  // "Sign in" / "Sign in again" for a coding CLI on this computer
  // (cmaiDesktop.agent.runtimeLogin): a terminal window opens on the CLI's
  // own sign-in, so nobody has to type `cma-agent runtimes:login …`. No
  // approval card: the window is visible, does nothing until the user acts
  // in it, and the command is the companion's own with a CLI id checked
  // against a fixed list and a login name checked against its format. Same
  // origin gate; logged with the rest. Answers { ok, runtime, profile } once
  // the window is open, or { ok: false, error }; how the sign-in ended goes
  // to the page afterwards as cfa:agent-login-result.
  ipcMain.handle('cfa:agent-runtime-login', async (event, input) => {
    if (!fromAppFrame(event) || !agentInstaller) return null
    const target = `Opens a terminal window to sign in ${String((input && input.runtime) || '').slice(0, 40)}`
    try {
      const result = await agentInstaller.signIn({
        runtime: input && input.runtime,
        profile: input && input.profile,
        onResult: (outcome) => {
          localAccess?.recordResult({ tool: 'sign_in_agent', target, ok: outcome.ok })
          if (!event.sender.isDestroyed()) event.sender.send('cfa:agent-login-result', outcome)
        },
      })
      return { ok: true, runtime: result.runtime, profile: result.profile }
    } catch (error) {
      localAccess?.recordResult({ tool: 'sign_in_agent', target, ok: false })
      return { ok: false, error: String(error.message || error).slice(0, 400) }
    }
  })

  // "Add a folder" on this computer's Devices row (cmaiDesktop.agent.addRepo,
  // no arguments): the page never names a path. The native folder picker
  // opens over the app window, and the folder the user picks there is shared
  // with the companion (`cma-agent repos:add`). Picking the folder is the
  // approval; closing the picker shares nothing. Same origin gate, logged
  // with the rest. Answers { ok, path, name }, { ok: false, cancelled: true }
  // or { ok: false, error }.
  ipcMain.handle('cfa:agent-add-repo', async (event) => {
    if (!fromAppFrame(event) || !agentInstaller) return null
    const status = await agentInstaller.status().catch(() => null)
    if (!status || !status.supported) return { ok: false, error: (status && status.message) || 'This computer can’t share folders from the app.' }
    if (!status.installed) return { ok: false, error: 'cma-agent isn’t set up on this computer yet.' }
    const win = BrowserWindow.fromWebContents(event.sender)
    const picked = await dialog.showOpenDialog(win || undefined, {
      title: 'Share a folder with Configure My AI',
      buttonLabel: 'Share',
      properties: ['openDirectory', 'createDirectory'],
    }).catch(() => null)
    if (!picked || picked.canceled || !picked.filePaths || !picked.filePaths[0]) return { ok: false, cancelled: true }
    const folder = picked.filePaths[0]
    try {
      const shared = await agentInstaller.addRepo({ folder })
      localAccess?.recordResult({ tool: 'share_folder', target: shared.path, ok: true })
      return { ok: true, path: shared.path, name: shared.name }
    } catch (error) {
      localAccess?.recordResult({ tool: 'share_folder', target: folder, ok: false })
      return { ok: false, error: String(error.message || error).slice(0, 400) }
    }
  })

  // The WEB-deploy refresh (cmaiDesktop.reloadForWebUpdate, asked for by the
  // Rails app's lib/app_version.js when GET /version says a new release is
  // live). Distinct from the SHELL updater above: nothing here downloads or
  // installs a binary — it clears what can serve the old release (the HTTP
  // cache; service workers and CacheStorage, per web-refresh.js, which is
  // the one place the "never localStorage / IndexedDB / cookies" rule is
  // written down) and reloads the CURRENT url of the asking frame, not a
  // bounce to the start page. The default persistent session stays exactly
  // that: composer drafts and the remember-me cookie survive.
  ipcMain.handle('cfa:web-refresh', async (event) => {
    if (!fromAppFrame(event)) return false
    try {
      await session.defaultSession.clearCache()
      await session.defaultSession.clearStorageData(webRefreshClearOptions())
    } catch {
      // A cache that would not clear still gets the hard reload below —
      // reloadIgnoringCache revalidates the document either way.
    }
    event.sender.reloadIgnoringCache()
    return true
  })

  // The site's live voice chat (cmaiDesktop.microphone, src/microphone.js):
  // ask the OS for the microphone before the page calls getUserMedia, and
  // open the OS microphone pane from the overlay's Settings link. Only the
  // app's own frame may ask.
  const microphone = createMicrophone({ systemPreferences, openExternal: (url) => shell.openExternal(url) })
  ipcMain.handle('cfa:mic-request', (event) => {
    if (!fromAppFrame(event)) return { granted: false, status: 'denied' }
    return microphone.request()
  })
  ipcMain.handle('cfa:mic-settings', (event) => {
    if (!fromAppFrame(event)) return false
    return microphone.openSettings()
  })

  // The page's last resort, behind its "Restart required" card: a refresh
  // that came back still on the old release. Same defer-a-tick pattern as
  // updater.installNow — let the invoke's turn finish before teardown.
  ipcMain.handle('cfa:relaunch', (event) => {
    if (!fromAppFrame(event)) return false
    setImmediate(() => {
      app.relaunch()
      app.quit()
    })
    return true
  })
}

// The one approval card "Set up this computer" shows, whichever way it was
// asked for: the page's button (cfa:agent-install), a setup link, or a
// handoff from the web (src/agent-setup.js).
const SETUP_TARGET = [
  'Installs cma-agent in ~/.configure-my-ai',
  'No admin password needed',
  'Gets Node.js from nodejs.org if missing',
  'Checks each download before using it',
  'Pairs this computer with your account',
  'Starts cma-agent now and at login',
].join('\n')
const SETUP_CARD = Object.freeze({
  tool: 'install_agent',
  title: 'Set up this computer for Configure My AI?',
  detail: 'Your bots can then run on this computer, using the coding CLI you sign into.',
  target: SETUP_TARGET,
  allowLabel: 'Install',
})

// The renderer is a website; it should hold website permissions. Notifications,
// fullscreen and the clipboard are part of the product (web push, video, copy).
// The microphone is too: the composer dictates into the same field as on the
// web. Camera, geolocation and the rest are not, and nothing off-host gets
// anything at all.
//
// Chromium asks twice — a synchronous check, then a request. Both have to
// agree. Granting the request and refusing the check is how getUserMedia
// fails with NotAllowedError before the OS prompt ever appears. On macOS the
// request also has to pass TCC (systemPreferences.askForMediaAccess); the
// Chromium grant is not enough on its own.
function restrictPermissions () {
  const allowed = new Set(['notifications', 'fullscreen', 'clipboard-sanitized-write', 'media'])

  session.defaultSession.setPermissionCheckHandler((contents, permission, requestingOrigin, details) => {
    if (!fromApp(contents, requestingOrigin)) return false
    if (permission === 'media') return mediaIsAudio(details)
    return allowed.has(permission)
  })

  session.defaultSession.setPermissionRequestHandler((contents, permission, callback, details) => {
    if (!fromApp(contents) || !allowed.has(permission)) {
      callback(false)
      return
    }
    if (permission !== 'media') {
      callback(true)
      return
    }
    if (!mediaIsAudio(details)) {
      callback(false)
      return
    }
    grantMicrophone(callback)
  })
}

// The Computer menu's checkbox shows what it was last clicked to; a change
// made from the site's account menu has to reach it too, or the two
// disagree until the next launch.
const LOCAL_TOOLS_MENU_LABEL = 'Allow Bots to Ask to Use This Computer'
function syncLocalToolsMenuItem (on) {
  const walk = (items) => {
    for (const item of items || []) {
      if (item.type === 'checkbox' && item.label === LOCAL_TOOLS_MENU_LABEL) item.checked = on
      if (item.submenu) walk(item.submenu.items)
    }
  }
  walk(Menu.getApplicationMenu()?.items)
}

function fromApp (contents, origin) {
  if (origin && isAppUrl(origin)) return true
  const url = contents?.getURL?.()
  return Boolean(url && isAppUrl(url))
}

// Chromium names the capture as details.mediaTypes (request) or
// details.mediaType (check). SpeechRecognition sometimes sends neither;
// an unspecified media request is the microphone, not the camera.
function mediaIsAudio (details) {
  const types = details?.mediaTypes
  if (Array.isArray(types) && types.length > 0) return types.includes('audio')
  const type = details?.mediaType
  if (type && type !== 'unknown') return type === 'audio'
  return true
}

function grantMicrophone (callback) {
  if (process.platform !== 'darwin') {
    callback(true)
    return
  }
  if (systemPreferences.getMediaAccessStatus('microphone') === 'granted') {
    callback(true)
    return
  }
  systemPreferences.askForMediaAccess('microphone')
    .then((granted) => callback(Boolean(granted)))
    .catch(() => callback(false))
}

app.setName('Configure My AI')
tagUserAgent()

// configuremyai:// links (the web's one-click "Set up this computer",
// src/agent-setup.js). The OS hands a link to a running app on macOS
// (open-url) and to a NEW process everywhere else, so there is one instance:
// a second launch passes its arguments to the first and goes away, which
// also means opening the app twice brings the window forward instead of
// starting a second copy. Registered for packaged builds only; a dev run
// takes the link as an argument (npm start -- configuremyai://…).
const takeSetupLink = (link) => {
  if (!link) return
  if (agentSetup) agentSetup.handleLink(link)
  else pendingSetupLink = link
}
if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', (_event, argv) => {
    if (app.isReady()) openApp()
    takeSetupLink(setupLinkIn(argv))
  })
}
app.on('open-url', (event, url) => {
  event.preventDefault()
  takeSetupLink(setupLinkIn([url]))
})
if (app.isPackaged) {
  try { app.setAsDefaultProtocolClient(SETUP_PROTOCOL) } catch {}
}

// Linux: run as a native Wayland client when the session is Wayland (Omarchy /
// Hyprland always is) and fall back to X11 otherwise. Recent Electron already
// defaults to this; saying so keeps it true on any build, and native Wayland is
// what makes the window crisp on fractional scaling and tile cleanly.
if (process.platform === 'linux') {
  app.commandLine.appendSwitch('ozone-platform-hint', 'auto')
}

// No pinch zoom, a native text-field menu with spelling suggestions, for
// every window as it is created (src/native-feel.js).
installNativeFeel(app)

app.whenReady().then(() => {
  restrictPermissions()
  registerIpc()
  // Bots' local computer access: shell, files and screenshot on THIS machine,
  // every call approved by the user (src/local-tools-main.js).
  // The shell's own switches (src/prefs.js), read before the menu so its
  // "Show Island" checkbox starts from the saved value.
  prefs = createPrefs({ file: path.join(app.getPath('userData'), 'prefs.json') })
  localAccess = initLocalTools({ prefs })
  // cma-agent set up from the app (src/agent-installer.js). A companion with
  // no login item (Linux without a systemd user session) is started here.
  agentInstaller = createAgentInstaller({
    appUrl: APP_URL,
    fetch: (url, init) => net.fetch(url, init),
    log: (msg) => console.log(`[agent-installer] ${msg}`),
  })
  agentInstaller.ensureRunning().catch(() => {})
  // Setup asked for from the web: a configuremyai://setup-computer link, or
  // a handoff the server holds for this account (src/agent-setup.js). Both
  // show the same approval card first. Progress goes to the page when it is
  // ours; the end is the Devices page, or a dialog saying what went wrong.
  agentSetup = createAgentSetup({
    request: electronRequest,
    installer: agentInstaller,
    card: SETUP_CARD,
    confirm: async (card) => {
      if (!localAccess) return false
      const allowed = await localAccess.confirm(card)
      return allowed
    },
    onProgress: (text) => {
      const contents = mainWindow && !mainWindow.isDestroyed() ? mainWindow.webContents : null
      if (contents && isAppUrl(contents.getURL())) contents.send('cfa:agent-progress', String(text))
    },
    onDone: () => {
      localAccess?.recordResult({ tool: SETUP_CARD.tool, target: SETUP_CARD.target, ok: true })
      openApp()
      mainWindow.loadURL(`${APP_URL}${DEVICES_PATH}`)
    },
    onError: (message) => {
      localAccess?.recordResult({ tool: SETUP_CARD.tool, target: SETUP_CARD.target, ok: false })
      dialog.showMessageBox({ type: 'warning', message: 'This computer wasn’t set up', detail: message, buttons: ['OK'] }).catch(() => {})
    },
    log: (msg) => console.log(`[agent-setup] ${msg}`),
  })
  installMenu({
    localAccess,
    prefs,
    appUrl: APP_URL,
    startUrl: START_URL,
    getWindow: () => mainWindow,
    onCheckForUpdates: () => updater.checkForUpdates({ getWindow: () => mainWindow }),
  })
  createMainWindow()
  // A link this launch was started with (Windows / Linux: an argument;
  // macOS: open-url, which may have fired before now), else whatever the
  // web is holding for this account.
  const launchLink = pendingSetupLink || setupLinkIn(process.argv)
  pendingSetupLink = null
  if (launchLink) agentSetup.handleLink(launchLink)
  else agentSetup.checkHandoff().catch(() => {})
  // Background update checks; the "Update Ready" modal appears once a newer
  // signed build has downloaded. See src/updater.js.
  updater.initAutoUpdates({ getWindow: () => mainWindow })

  startWidgetFeedAndTray()

  // The Dock icon: bring the app window back. Keyed on the main window, not
  // on "no windows at all" — other windows (an OAuth popup, the widget) don't
  // stand in for it.
  app.on('activate', () => {
    if (!mainWindow) createMainWindow()
  })
})

// Show the app window, creating it if it was closed. From the tray the app
// isn't frontmost, so macOS needs it brought forward too.
function openApp () {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createMainWindow()
  } else {
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.show()
    mainWindow.focus()
  }
  if (process.platform === 'darwin') app.focus({ steal: true })
}

// Where a bot lives when the widget state has no url for it: the manager's
// home, or the bot's autopilot page.
function botUrl (id) {
  return id === 'manager' ? `${APP_URL}/home` : `${APP_URL}/autopilot/bots/${encodeURIComponent(id)}`
}

// Open a bot in the app window: the page does it as a Turbo visit when it has
// registered for widget commands (cmaiDesktop.widget.onCommand); otherwise —
// an older site, the offline page, a window still loading — the preload
// bounces the command back (cfa:widget-command-unhandled) and main loads the
// bot's URL. `url`: a page of ours to open instead (a recents card row: the
// bot's session, or Home with a manager thread active).
function openBot (botId, url = null) {
  const id = validId(botId)
  if (!id) return
  const known = url && isAppUrl(url) ? { url } : botById(widgetStore?.get(), id)
  const wasOpen = Boolean(mainWindow && !mainWindow.isDestroyed())
  openApp()
  const contents = mainWindow.webContents
  if (wasOpen && isAppUrl(contents.getURL()) && !contents.isLoading()) {
    contents.send('cfa:widget-command', { type: 'open-bot', bot_id: id, url: known?.url || botUrl(id) })
  } else {
    mainWindow.loadURL(known?.url || botUrl(id))
  }
}


// Switch workspace (tray or dock): the server switches, the widget state is
// refetched with the new workspace's seats, and the app window — if it is
// showing the app — follows (workspaces.js decides reload vs. home).
async function switchWorkspace (id) {
  widget?.collapse()
  const ok = await widgetFeed.switchWorkspace(id).catch(() => false)
  if (!ok || !mainWindow || mainWindow.isDestroyed()) return ok
  const next = afterSwitch(mainWindow.webContents.getURL())
  if (next.action === 'reload') mainWindow.webContents.reload()
  if (next.action === 'load') mainWindow.loadURL(next.url)
  return ok
}

// A chat may have moved — a cable ping (any reason; it may name the chat), or
// a message sent from the dock or the island: the chat open in the dock and
// the island's Manager thread refetch, each only if it is open (and each
// debounced, one fetch at a time). The main window is never touched: the web
// app keeps its own page up to date.
function refreshOpenChats (ping, { except = null } = {}) {
  if (except !== 'widget') widget?.refreshConversation?.(ping)
  if (except !== 'island') island?.refreshComposer?.(ping)
}

function startWidgetFeedAndTray () {
  if (!prefs) prefs = createPrefs({ file: path.join(app.getPath('userData'), 'prefs.json') })
  widgetStore = createWidgetStore()
  // Push: the server pings the widget's signed stream over ActionCable and
  // the feed refetches (src/widget-cable.js); the feed's poll is the fallback.
  cable = typeof WebSocket === 'function'
    ? createCable({ WebSocketImpl: WebSocket, getCookieHeader: electronCookieHeader, onRefetch: () => widgetFeed.refresh().catch(() => {}), onThreads: () => widget?.refreshThreads?.(), onChat: (ping) => refreshOpenChats(ping) })
    : null
  widgetFeed = createWidgetFeed({ store: widgetStore, request: electronRequest, stream: electronStream, onStream: (name) => cable?.setStream(name) })
  widgetFeed.start()
  // The CFA avatar stylesheet the dock and the island share, cached on disk.
  const avatarCss = createAvatarCssCache({ dir: path.join(app.getPath('userData'), 'avatar-css'), fetchText: electronFetchText })
  // The web app's chat tokens for quick chat (src/chat-tokens.js), likewise.
  const chatCss = createAvatarCssCache({ dir: path.join(app.getPath('userData'), 'chat-css'), fetchText: electronFetchText, sanitize: sanitizeChatTokens, validUrl: validChatCssUrl })

  // "App icon: your Manager" (src/app-icon.js): the Dock / taskbar icon
  // wears the Manager's face while the account menu's switch is on.
  appIconApplier = createElectronApplier({ app, BrowserWindow, nativeImage })
  appIcon = createAppIconController({
    prefs,
    store: widgetStore,
    getCss: (url) => (url ? avatarCss.get(url) : Promise.resolve(null)),
    render: createElectronRenderer({ BrowserWindow, ipcMain }),
    apply: appIconApplier.apply,
    restore: appIconApplier.restore,
    log: (msg) => console.warn(`[app-icon] ${msg}`),
  })

  // Workspace logos for the native switcher menus (src/workspace-logos.js),
  // fetched as soon as a feed names them.
  const logos = createElectronLogoCache()
  widgetStore.onChange((state) => logos.warm(state))

  // The app icon's badge follows the store: a Tasks count that moved, a
  // workspace switch, signing out (0).
  widgetStore.onChange((state) => appBadge.fromState(state))

  // The manager is the default focus on launch: the first state this run
  // sees puts the focus back on it, whatever the last session left.
  const offFirstState = widgetStore.onChange((state) => {
    if (!state) return
    offFirstState()
    if (state.manager && state.focused_bot_id !== state.manager.id) widgetFeed.setFocus(state.manager.id).catch(() => {})
  })

  const actions = {
    openApp,
    openBot,
    switchWorkspace,
    setPinned: (id, on) => { widgetFeed.setPinned(id, on).catch(() => {}) },
    setShowWidget: (on) => {
      prefs.set({ showWidget: Boolean(on) })
      widgetFeed.setEnabled(Boolean(on)).catch(() => {})
    },
    setShowIsland: (on) => { prefs.set({ showIsland: Boolean(on) }) },
    setShowFinishedWork: (on) => { prefs.set({ showFinishedWork: Boolean(on) }) },
    setHideWhenNotInUse: (on) => { prefs.set({ hideWhenNotInUse: Boolean(on) }) },
    setIslandShortcut: (id) => { prefs.set({ islandShortcut: id }) },
    isShortcutUnavailable: () => Boolean(island?.shortcutUnavailable()),
    setHaptics: (on) => { prefs.set({ hapticsEnabled: Boolean(on) }) },
    setShareScreen: (on) => { prefs.set({ shareScreen: Boolean(on) }) },
    setKeepRunning: (on) => { prefs.set({ keepRunningInBackground: Boolean(on) }) },
    setOpenAtLogin: (on) => {
      try {
        app.setLoginItemSettings({ openAtLogin: Boolean(on) })
      } catch {}
      trayHandle?.render()
    },
    quit: () => app.quit(),
  }

  // Trackpad haptics for the island and the dock (src/haptics.js): a fixed
  // osascript helper on macOS, nothing elsewhere; off with the pref or
  // while the system asks for reduced motion.
  const haptics = createHaptics({
    enabled: () => prefs.get().hapticsEnabled !== false,
    reducedMotion: () => {
      try { return Boolean(systemPreferences.getAnimationSettings().prefersReducedMotion) } catch { return false }
    },
    spawn: require('node:child_process').spawn,
  })
  app.on('will-quit', () => haptics.shutdown())

  // "Let Manager see your screen" (src/screen-share.js): a screenshot only
  // when the user asks in the widget's chat, with the island (and the
  // composer) saying "Viewing your screen" while it is taken.
  const screenShare = createElectronScreenShare({
    isEnabled: () => prefs.get().shareScreen === true,
    onIndicator: (on) => {
      island?.setCapturing(on)
      widget?.setCapturing(on)
    },
    ownWindows: () => [widget?.window(), ...(island?.windows() || [])],
    // The island's Screenshot ▸ Select area (src/area-select.js).
    selectArea: (() => { const areas = createAreaSelect(); return (image) => areas.select(image) })(),
  })

  // "Take a screenshot" in the app window's "+" menu (the site's
  // pill_composer, through cmaiDesktop.captureScreen): the same broker and
  // consent as above (src/app-screenshot.js). Off, the switch is asked
  // about first; the app window stays out of the shot.
  const captureForApp = createAppScreenshot({
    screenShare,
    isEnabled: () => prefs.get().shareScreen === true,
    enable: () => prefs.set({ shareScreen: true }),
    confirm: async () => {
      const { response } = await dialog.showMessageBox(mainWindow || undefined, {
        type: 'question',
        buttons: ['Turn On and Take Screenshot', 'Cancel'],
        defaultId: 0,
        cancelId: 1,
        message: 'Let Manager see your screen?',
        detail: 'Configure My AI only captures your screen when you ask, and adds it to this message. You can turn this off any time in the menu bar or the app menu.',
      })
      return response === 0
    },
    protect: async (fn) => {
      const win = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null
      try { win?.setContentProtection(true) } catch {}
      try { return await fn() } finally { try { if (win && !win.isDestroyed()) win.setContentProtection(false) } catch {} }
    },
    notify: async (refusal) => {
      const { response } = await dialog.showMessageBox(mainWindow || undefined, { type: 'info', buttons: ['Open System Settings', 'Cancel'], defaultId: 0, cancelId: 1, message: 'Screen Recording is off for Configure My AI', detail: refusal.message || '' })
      return response === 0
    },
    openSettings: () => openScreenSettings(),
  })
  // Only the app's own frame may ask (the same gate as cfa:mic-request).
  ipcMain.handle('cfa:capture-screen', (event) => {
    if (!senderAllowed((event.senderFrame && event.senderFrame.url) || event.sender.getURL())) return null
    return captureForApp().catch(() => null)
  })

  // The island's Record screen and Voice note (src/recorder.js): saved to
  // ~/Movies/Configure My AI, kept on this computer.
  recorder = createRecorder({
    folder: () => path.join(app.getPath('videos'), RECORDINGS_FOLDER),
    permission: (kind) => recordingPermission(kind),
    onChange: (state) => island?.setRecording(state),
    onSaved: (saved) => island?.recordingSaved(saved),
    onError: (code, kind) => island?.recordingError(code, kind),
  })
  recorder.registerIpc()

  // The floating dock (src/widget-window.js): its own window, its own
  // lifecycle — shown while the pref is on and someone is signed in,
  // whatever the main window is doing.
  // A Manager voice memo's audio for the dock and the island (their windows
  // have no web session): fetched here, on the signed-in default session.
  const fetchAudio = createAudioFetcher({ net, session, isAppUrl })
  // A link's preview card under a bubble (src/link-previews.js), asked of
  // our server on the same signed-in session.
  const fetchLinkPreview = createLinkPreviewFetcher({ request: electronRequest })
  // The island composer's "/" menu (src/slash-menu.js): GET /composer/menu
  // on the same session, kept for a minute.
  const fetchComposerMenu = createComposerMenuFetcher({ request: electronRequest })
  // "Sign in again" on a Manager reply's notice (src/runtime-sign-in.js).
  const runtimeSignIn = createRuntimeSignIn({
    agent: agentInstaller,
    feed: widgetFeed,
    openInApp: (url) => { openApp(); mainWindow.loadURL(url) },
    record: (entry) => localAccess?.recordResult(entry),
  })
  // The recovery card's actions, for the dock and the island
  // (src/provider-notice.js): the shell's sign-in, our pages in the app
  // window, a billing page in the browser, the server's provider action.
  const noticeActions = createNoticeActions({
    runtimeSignIn,
    providerAction: (messageId, body) => widgetFeed.providerAction(messageId, body),
    openInApp: (url) => { openApp(); mainWindow.loadURL(url) },
    openLink: (url) => openChatLink(url),
    conversationFrom,
  })
  widget = createWidgetController({
    fetchAudio,
    fetchLinkPreview,
    noticeActions,
    store: widgetStore,
    openLink: (url) => openChatLink(url),
    copyText: (text) => clipboard.writeText(text),
    prefs,
    feed: widgetFeed,
    getMainWindow: () => mainWindow,
    openBot,
    switchWorkspace: (id) => switchWorkspace(id),
    logos,
    positionFile: path.join(app.getPath('userData'), 'widget-position.json'),
    avatarCss,
    screenShare,
    openScreenSettings: () => openScreenSettings(),
    chatCss,
    // A bot's answer arrived: the island swaps to "New message" (its hook).
    onResponseArrived: (arrival) => island?.responseArrived(arrival),
    // The chat open in the widget: its face joins the island's active row.
    onOpenChange: (botId) => island?.setOpenBot(botId),
    // The open chat's poll backs off while the cable is up (it pings).
    cableLive: () => cable?.state() === 'live',
    // A message went from the dock: the island's Manager thread follows.
    onSent: (sentTo) => refreshOpenChats({ botId: sentTo?.bot_id }, { except: 'widget' }),
    haptics,
  })
  widget.registerIpc(ipcMain)
  widget.sync()

  // The status pill on the top or bottom edge, round the notch at top
  // centre (src/island-window.js): shown while the pref is on — the bot that
  // needs the user, or a calm idle pill. devOverrides: CMA_SIMULATE_NOTCH
  // draws a notch on any display, in unpackaged builds only.
  island = createIslandController({
    fetchAudio,
    fetchLinkPreview,
    fetchComposerMenu,
    noticeActions,
    runtimeSignIn,
    store: widgetStore,
    prefs,
    feed: widgetFeed,
    getMainWindow: () => mainWindow,
    openBot,
    openApp,
    avatarCss,
    chatCss,
    // The composer's actions menu (src/island-actions.js).
    screenShare,
    recorder,
    // "Attach file": the files are read and uploaded with the next message;
    // their paths never leave main.
    pickFile: async () => {
      const { canceled, filePaths } = await dialog.showOpenDialog(island?.window() || undefined, { properties: ['openFile', 'multiSelections'] })
      return canceled || !filePaths?.length ? null : filePaths
    },
    statFile: (file) => {
      try { const st = fs.statSync(file); return { isFile: st.isFile(), size: st.size } } catch { return null }
    },
    readFile: (file) => fs.promises.readFile(file),
    openLink: (url) => openChatLink(url),
    copyText: (text) => clipboard.writeText(text),
    showInFolder: (file) => shell.showItemInFolder(file),
    openScreenSettings: () => openScreenSettings(),
    localTools: () => Boolean(localAccess?.isEnabled()),
    // A message went from the island: the dock's open chat follows.
    onSent: (sentTo) => refreshOpenChats({ botId: sentTo?.bot_id }, { except: 'island' }),
    haptics,
    devOverrides: !app.isPackaged,
  })
  island.registerIpc(ipcMain)
  island.sync()
  // The screen locked or asleep, reduced transparency (src/ambient.js): the
  // dock's and the island's looping animations hold still, their tints go
  // solid.
  const ambient = createAmbient({
    powerMonitor,
    nativeTheme,
    systemPreferences,
    onChange: (state) => { widget?.setAmbient(state); island?.setAmbient(state) },
  })
  widget.setAmbient(ambient.state())
  island.setAmbient(ambient.state())
  // The island's shortcut (and any other) goes with the app.
  app.on('will-quit', () => globalShortcut.unregisterAll())

  try {
    trayHandle = createTray({
      store: widgetStore,
      prefs,
      actions,
      logos,
      appIcon,
      getOpenAtLogin: () => {
        try { return app.getLoginItemSettings().openAtLogin } catch { return false }
      },
    })
  } catch {
    // Some Linux desktops have no status-icon host (no AppIndicator); the app
    // works the same without the tray.
    trayHandle = null
  }
}

// Chromium writes cookies to disk on a lazy timer (~30s). A quit that lands
// between flushes loses whatever changed since the last one — most painfully
// the fresh remember-me cookie of someone who signed in and quit, who then
// had to sign in again next launch. Signed-in persistence is the server's
// job (the Rails app forces Devise's persistent remember cookie for this
// app's user agent); this makes sure that cookie actually reaches disk.
// Fire-and-forget: quit must never hang on it.
app.on('before-quit', () => {
  isQuitting = true
  cable?.stop()
  try {
    session.defaultSession.cookies.flushStore().catch(() => {})
  } catch {}
})

// Closing the last window: with "Keep Running in Background" on (the default
// on macOS, where leaving the app in the Dock is the convention) the app stays
// up — the menu bar item / tray icon keeps the bot status and the widget stays
// on screen — and the tray's Open brings the window back. Off, it quits.
app.on('window-all-closed', () => {
  if (isQuitting) return
  if (!prefs || !prefs.get().keepRunningInBackground) app.quit()
})
