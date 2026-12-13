'use strict'

// The menu bar item (macOS) / tray icon (Windows, Linux): the focused bot and
// how many things need you, readable without opening the app — "Max · 2" next
// to the clock on a Mac — and a menu to open the app, switch workspace, pick
// which bots sit in the floating dock, and the shell's own switches.
//
// The title, tooltip and menu template are pure functions of the widget
// state (widget-state.js) and the prefs, so they are unit-tested without
// Electron (test/tray.test.js); createTray is the thin Electron half.

const path = require('node:path')
const { focusedBot, stateLabel } = require('./widget-state')
const { workspaceMenuItems } = require('./workspaces')
const { shortcutMenuItems } = require('./island-composer')
// The same count as the jelly badge on the dock and the island: 1..99, then
// "99+" (jelly-badge.js; the tray title is native text, so only the count).
const { formatCount: needsText } = require('./jelly-badge')

// "Max · 2" — the focused bot's name and the needs-you count; just the name
// when nothing is waiting; empty (icon only) before there is any state, so a
// signed-out app shows no stale name.
// The menu bar label is the app's name, not the focused bot's (t501u); the
// bot icon stays beside it and the bot's name lives in the tooltip and menu.
const TRAY_LABEL = 'Config My AI'

// How many things are in progress on the workspace (widget-state.js
// `running`: the web app, the desktop, bots, the manager). 0 from an older
// server.
const runningCount = (state) => (Array.isArray(state?.running) ? state.running.length : 0)

// "Config My AI · 2" while things need you; "Config My AI · 3 running" while
// nothing needs you but work is in progress anywhere on the workspace; just
// the name when all is quiet.
function trayTitle (state) {
  if (!state) return ''
  const needs = needsText(state.needs_you)
  if (needs) return `${TRAY_LABEL} · ${needs}`
  const running = runningCount(state)
  return running ? `${TRAY_LABEL} · ${needsText(running)} running` : TRAY_LABEL
}

function trayTooltip (state) {
  const bot = focusedBot(state)
  if (!bot) return 'Configure My AI'
  const needs = state.needs_you
  const running = runningCount(state)
  const tail = (needs > 0 ? ` — ${needs} need${needs === 1 ? 's' : ''} you` : '') +
    (running > 0 ? ` — ${running} running` : '')
  return `Configure My AI — ${bot.name}: ${stateLabel(bot)}${tail}`
}

function botLabel (name, needsCount) {
  return needsCount > 0 ? `${name} (${needsText(needsCount)})` : name
}

// The context menu, as a Menu.buildFromTemplate template.
//   state   — validated widget state, or null (signed out / not loaded yet)
//   options — { prefs: { showWidget, keepRunningInBackground }, openAtLogin,
//               platform }
//   actions — { openApp, openBot(id), switchWorkspace(id), setPinned(id, on),
//               setShowWidget(on), setShowIsland(on), setShowFinishedWork(on),
//               setHideWhenNotInUse(on),
//               setIslandShortcut(id),
//               setKeepRunning(on), setOpenAtLogin(on),
//               quit }
function trayMenuTemplate (state, options, actions) {
  const { prefs = {}, openAtLogin = false, platform = process.platform } = options || {}
  const template = [
    { id: 'open', label: 'Open Configure My AI', click: () => actions.openApp() },
    { type: 'separator' },
  ]

  const bot = focusedBot(state)
  if (bot) {
    template.push({
      id: 'focused-bot',
      label: `${bot.name} — ${stateLabel(bot)}`,
      click: () => actions.openBot(bot.id),
    })
  } else {
    template.push({ id: 'focused-bot', label: 'Sign in to see your bots…', click: () => actions.openApp() })
  }

  if (state) {
    template.push({
      id: 'workspaces',
      label: 'Workspaces',
      enabled: state.workspaces.length > 0,
      submenu: workspaceMenuItems(state, actions, { iconFor: options?.iconFor, header: true, platform }),
    })

    const bots = []
    if (state.manager) {
      // The manager always sits first in the dock; it can't be unpinned.
      bots.push({
        id: `bot-${state.manager.id}`,
        label: botLabel(state.manager.name, state.manager.needs_count),
        type: 'checkbox',
        checked: true,
        enabled: false,
      })
    }
    if (state.manager && state.seats.length) bots.push({ type: 'separator' })
    for (const seat of state.seats) {
      bots.push({
        id: `bot-${seat.bot_id}`,
        label: botLabel(seat.name, seat.needs_count),
        type: 'checkbox',
        checked: seat.pinned,
        click: () => actions.setPinned(seat.bot_id, !seat.pinned),
      })
    }
    template.push({ id: 'bots', label: 'Bots', enabled: bots.length > 0, submenu: bots })
  }

  template.push(
    { type: 'separator' },
    {
      id: 'show-widget',
      label: 'Show Widget',
      type: 'checkbox',
      checked: Boolean(prefs.showWidget),
      click: () => actions.setShowWidget(!prefs.showWidget),
    },
    {
      id: 'show-island',
      label: 'Show Island',
      type: 'checkbox',
      checked: Boolean(prefs.showIsland),
      // Electron flips a checkbox before click, so item.checked is what the
      // user asked for; the snapshot is the fallback (and what tests pass).
      click: (item) => actions.setShowIsland(typeof item?.checked === 'boolean' ? item.checked : !prefs.showIsland),
    },
    // Haptic feedback on the trackpad (haptics.js): macOS only.
    ...(platform === 'darwin' ? [{
      id: 'haptics',
      label: 'Haptic Feedback',
      type: 'checkbox',
      checked: prefs.hapticsEnabled !== false,
      click: (item) => actions.setHaptics?.(typeof item?.checked === 'boolean' ? item.checked : prefs.hapticsEnabled === false),
    }] : []),
    {
      // A bot's finished answer drips out beside the dock (widget-view.js).
      id: 'show-finished-work',
      label: 'Show Finished Work',
      type: 'checkbox',
      checked: prefs.showFinishedWork !== false,
      enabled: Boolean(prefs.showWidget),
      click: (item) => actions.setShowFinishedWork?.(typeof item?.checked === 'boolean' ? item.checked : prefs.showFinishedWork === false),
    },
    {
      // The dock tucks into its edge when unused, leaving a 3px strip
      // (auto-hide.js); off by default.
      id: 'hide-when-not-in-use',
      label: 'Hide When Not in Use',
      type: 'checkbox',
      checked: prefs.hideWhenNotInUse === true,
      enabled: Boolean(prefs.showWidget),
      click: (item) => actions.setHideWhenNotInUse?.(typeof item?.checked === 'boolean' ? item.checked : prefs.hideWhenNotInUse !== true),
    },
    {
      // The global shortcut that opens the island's Manager composer.
      id: 'island-shortcut',
      label: 'Island Shortcut',
      enabled: Boolean(prefs.showIsland),
      submenu: shortcutMenuItems(prefs.islandShortcut, { platform, unavailable: Boolean(options?.shortcutUnavailable) }, (id) => actions.setIslandShortcut?.(id)),
    },
    {
      // The widget's Share screen (screen-share.js): off by default.
      id: 'share-screen',
      label: 'Let Manager See Your Screen',
      type: 'checkbox',
      checked: Boolean(prefs.shareScreen),
      click: (item) => actions.setShareScreen?.(typeof item?.checked === 'boolean' ? item.checked : !prefs.shareScreen),
    },
    {
      id: 'keep-running',
      label: 'Keep Running in Background',
      type: 'checkbox',
      checked: Boolean(prefs.keepRunningInBackground),
      click: () => actions.setKeepRunning(!prefs.keepRunningInBackground),
    },
  )

  // Login items exist on macOS and Windows only (app.setLoginItemSettings);
  // Linux autostart is a .desktop file the distro owns.
  if (platform === 'darwin' || platform === 'win32') {
    template.push({
      id: 'open-at-login',
      label: 'Start at Login',
      type: 'checkbox',
      checked: Boolean(openAtLogin),
      click: () => actions.setOpenAtLogin(!openAtLogin),
    })
  }

  template.push(
    { type: 'separator' },
    { id: 'quit', label: 'Quit Configure My AI', click: () => actions.quit() },
  )
  return template
}

// The default menu bar / tray icon is the app icon's own face (the blue
// avatar), in colour on every platform — not a template image, which the OS
// would flatten to a black silhouette. 18/36/54px for the macOS menu bar
// (@2x and @3x are picked up by name); Windows and Linux scale it.
function trayIconPath (platform = process.platform) {
  return path.join(__dirname, 'assets', 'tray.png')
}

// The menu bar icon is 18pt tall on macOS, 16px elsewhere.
const traySize = (platform = process.platform) => (platform === 'darwin' ? 18 : 16)

// The Manager's face (app-icon.js renders it at 512px) as a tray icon with
// 1x/2x/3x representations so it stays sharp on Retina. null if it is empty.
function faceTrayIcon (nativeImage, face, size) {
  if (!face || face.isEmpty()) return null
  const icon = nativeImage.createEmpty()
  for (const scaleFactor of [1, 2, 3]) {
    const px = size * scaleFactor
    icon.addRepresentation({ scaleFactor, width: px, height: px, buffer: face.resize({ width: px, height: px, quality: 'best' }).toPNG() })
  }
  return icon
}

// appIcon is the "App icon: your Manager" controller (app-icon.js): while its
// switch is on and the face is drawn, the tray wears the Manager's avatar;
// otherwise (off, signed out, or the face failed to draw) the default avatar.
function createTray ({ store, prefs, actions, getOpenAtLogin, logos = null, appIcon = null, platform = process.platform }) {
  const { Tray, Menu, nativeImage } = require('electron')
  const defaultImage = nativeImage.createFromPath(trayIconPath(platform))
  let faceSource = null
  let faceImage = null
  const currentImage = () => {
    const face = appIcon?.current?.() || null
    if (!face) return defaultImage
    if (face !== faceSource) {
      faceSource = face
      try { faceImage = faceTrayIcon(nativeImage, face, traySize(platform)) } catch { faceImage = null }
    }
    return faceImage || defaultImage
  }
  let shown = currentImage()
  const tray = new Tray(shown)

  const render = () => {
    if (tray.isDestroyed()) return
    const image = currentImage()
    if (image !== shown) {
      shown = image
      tray.setImage(image)
    }
    const state = store.get()
    const template = trayMenuTemplate(state, { prefs: prefs.get(), openAtLogin: getOpenAtLogin(), platform, iconFor: logos?.iconFor, shortcutUnavailable: actions.isShortcutUnavailable?.() }, actions)
    tray.setContextMenu(Menu.buildFromTemplate(template))
    tray.setToolTip(trayTooltip(state))
    if (platform === 'darwin') tray.setTitle(trayTitle(state), { fontType: 'monospacedDigit' })
  }

  // Windows convention: a left click on the tray icon opens the app; the menu
  // is on right click (setContextMenu). macOS shows the menu on any click.
  if (platform === 'win32') tray.on('click', () => actions.openApp())

  // A workspace logo finishing its download rebuilds the menu with it.
  const unsubscribe = [store.onChange(render), prefs.onChange(render), ...(logos ? [logos.onChange(render)] : []), ...(appIcon?.onChange ? [appIcon.onChange(render)] : [])]
  render()

  return {
    tray,
    render,
    destroy () {
      for (const off of unsubscribe) off()
      if (!tray.isDestroyed()) tray.destroy()
    },
  }
}

module.exports = { trayTitle, trayTooltip, trayMenuTemplate, trayIconPath, traySize, faceTrayIcon, createTray }
