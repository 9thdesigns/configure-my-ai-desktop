'use strict'

// "App icon: your Manager": the Dock icon (macOS) or the window / taskbar
// icon (Windows, Linux) wears the Manager's face, the way the mobile app's
// home-screen icon does. Off by default; the switch is in the site's account
// menu (cmaiDesktop.appIcon) and kept in prefs.json (managerAppIcon).
//
// The face is the one the dock already draws (widget state: manager.avatar —
// the CFA face, a picture, or initials on the avatar colour), painted by the
// same avatar-render.js in a small offscreen window (app-icon.html) and
// captured to a PNG. It is redrawn only when the face itself changes (a new
// colour, shape or picture), never for a change of mood: the icon is the
// Manager at rest.
//
// Off again puts the app's own icon back (src/assets/app-icon*.png, copies
// of the bundle's icon).

const path = require('node:path')

const RENDER_SIZE = 512
const SETTLE_MS = 400

// What the icon depends on: the face, not its state. null without a manager.
function iconKey (manager) {
  if (!manager) return null
  const a = manager.avatar || {}
  if (a.image_url) return `image|${a.image_url}`
  if (a.tree) return `cfa|${a.key || JSON.stringify(a.tree)}`
  return `initials|${manager.name || ''}|${manager.avatar_color || ''}|${a.shape || ''}`
}

// The controller. Electron is injected (render / apply / restore) so the
// decisions are tested without it (test/app-icon.test.js).
//   render(manager, css) → Promise<image | null>
//   apply(image)         → put it on the Dock / windows
//   restore()            → the app's own icon
function createAppIconController ({ prefs, store, render, apply, restore, getCss = async () => null, timers = { setTimeout, clearTimeout }, log = () => {} }) {
  let shownKey = null // the face the icon wears now; null = the app's own
  let image = null
  let timer = null
  let generation = 0
  const listeners = new Set()
  // The tray (tray.js) wears the same face; it hears every change.
  const notify = () => { for (const fn of listeners) { try { fn(image) } catch {} } }

  const wanted = () => prefs.get().managerAppIcon === true

  async function sync () {
    timer = null
    const gen = ++generation
    if (!wanted()) {
      if (shownKey !== null) {
        shownKey = null
        image = null
        restore()
        notify()
      }
      return
    }
    const manager = store.get()?.manager || null
    const key = iconKey(manager)
    // Signed out (no Manager any more): back to the app's own icon, never a
    // stale face.
    if (!key && shownKey !== null) {
      shownKey = null
      image = null
      restore()
      notify()
      return
    }
    if (!key || key === shownKey) return
    try {
      const css = await getCss(store.get()?.avatar_css_url || null)
      const drawn = await render(manager, css)
      // A newer change (or the switch turned off) won the race.
      if (gen !== generation || !wanted() || !drawn) return
      image = drawn
      shownKey = key
      apply(drawn)
      notify()
    } catch (error) {
      log(`app icon: ${error.message}`)
    }
  }

  function schedule () {
    if (timer) timers.clearTimeout(timer)
    timer = timers.setTimeout(sync, SETTLE_MS)
  }

  const offPrefs = prefs.onChange(schedule)
  const offStore = store ? store.onChange(schedule) : () => {}
  schedule()

  return {
    // A window made after the icon was set (the main window reopened).
    current: () => image,
    // fn(image | null) after the face changes or goes back to the default.
    onChange (fn) {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
    enabled: wanted,
    set (on) {
      prefs.set({ managerAppIcon: on === true })
      return { enabled: wanted() }
    },
    stop () {
      offPrefs()
      offStore()
      if (timer) timers.clearTimeout(timer)
    },
  }
}

// ── Electron ────────────────────────────────────────────────────────────────

// Paint the manager in an offscreen window and capture it.
function createElectronRenderer ({ BrowserWindow, ipcMain }) {
  return function render (manager, css) {
    return new Promise((resolve, reject) => {
      const win = new BrowserWindow({
        show: false,
        width: RENDER_SIZE,
        height: RENDER_SIZE,
        useContentSize: true,
        transparent: true,
        frame: false,
        backgroundColor: '#00000000',
        webPreferences: {
          offscreen: true,
          preload: path.join(__dirname, 'app-icon-preload.js'),
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
        },
      })
      win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
      win.webContents.on('will-navigate', (e) => e.preventDefault())
      let done = false
      const finish = (fn) => {
        if (done) return
        done = true
        ipcMain.removeListener('cma-icon:ready', onReady)
        clearTimeout(timeout)
        fn()
        if (!win.isDestroyed()) win.destroy()
      }
      const onReady = (event) => {
        if (win.isDestroyed() || event.sender !== win.webContents) return
        win.webContents.capturePage().then((img) => finish(() => resolve(img.isEmpty() ? null : img)), (error) => finish(() => reject(error)))
      }
      const timeout = setTimeout(() => finish(() => reject(new Error('the face did not draw in time'))), 10000)
      ipcMain.on('cma-icon:ready', onReady)
      win.webContents.once('did-finish-load', () => win.webContents.send('cma-icon:paint', { manager, css }))
      win.loadFile(path.join(__dirname, 'app-icon.html'))
    })
  }
}

// Where the icon goes: the Dock on macOS, every window's icon elsewhere.
function createElectronApplier ({ app, BrowserWindow, nativeImage, platform = process.platform }) {
  const ownIcon = () => nativeImage.createFromPath(path.join(__dirname, 'assets', platform === 'darwin' ? 'app-icon-mac.png' : 'app-icon.png'))
  const put = (img) => {
    if (platform === 'darwin') {
      if (app.dock) app.dock.setIcon(img)
      return
    }
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) win.setIcon(img)
    }
  }
  return {
    apply: (img) => put(img),
    restore: () => put(ownIcon()),
    // A new window on Windows / Linux, while the face is on.
    dress: (win, img) => { if (img && platform !== 'darwin' && !win.isDestroyed()) win.setIcon(img) },
  }
}

module.exports = { iconKey, createAppIconController, createElectronRenderer, createElectronApplier, RENDER_SIZE }
