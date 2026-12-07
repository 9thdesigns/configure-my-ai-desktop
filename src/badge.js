'use strict'

// The app icon's badge (macOS dock, Linux Unity launchers; the Windows
// taskbar overlay is src/badge-overlay.js). Pure, so it is unit-testable
// (test/badge.test.js), the same split window-chrome.js makes.
//
// Its number is the active workspace's Tasks count: the widget feed's
// `tasks` (GET /desktop/widget.json), the same number as the web's Tasks
// chip. The store changes when that count moves (the server pings the
// widget stream) and when the workspace switches, so the badge follows
// both. Cleared at 0 and when signed out.
//
// The page's own count (the site's bot alerts call window.cmaiDesktop.setBadge,
// see src/preload.js) is used only while the feed has no Tasks count to give
// (an older site), so the two never fight over the icon.

const MAX_BADGE = 9999

// Any input → a whole number in 0..MAX_BADGE (NaN, negatives and junk → 0).
function badgeCount (input) {
  const n = Math.trunc(Number(input))
  if (!Number.isFinite(n) || n <= 0) return 0
  return Math.min(n, MAX_BADGE)
}

// Set the count on the app (macOS dock, Linux Unity launchers). On Windows
// app.setBadgeCount is a no-op; the taskbar overlay covers it there.
function applyBadge (app, input) {
  const count = badgeCount(input)
  if (app && typeof app.setBadgeCount === 'function') app.setBadgeCount(count)
  return count
}

// setOverlay(n): the Windows taskbar overlay (badge-overlay.js), or nothing.
function createAppBadge ({ app, setOverlay = () => {} }) {
  let tasks = null // the feed's count; null until it gives one
  let alerts = 0 // the page's count (cmaiDesktop.setBadge)
  let shown = null

  function render (force = false) {
    const n = badgeCount(tasks === null ? alerts : tasks)
    if (n === shown && !force) return n
    shown = n
    applyBadge(app, n)
    try { setOverlay(n) } catch {}
    return n
  }

  return {
    // The widget store's state; null is signed out, which clears the badge.
    fromState (state) {
      if (!state) {
        tasks = null
        alerts = 0
      } else {
        tasks = Number.isFinite(state.tasks) ? state.tasks : null
      }
      return render()
    },
    fromPage (input) {
      alerts = badgeCount(input)
      return render()
    },
    // A new main window has a bare taskbar button: draw the overlay again.
    refresh: () => render(true),
    count: () => shown || 0,
  }
}

module.exports = { MAX_BADGE, badgeCount, applyBadge, createAppBadge }
