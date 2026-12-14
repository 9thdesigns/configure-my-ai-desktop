'use strict'

// The "/" menu's lists for the island composer (slash-menu.js), asked of the
// server by main: GET /composer/menu (Composer::Menu: the Manager's skills,
// the bots the person may address, and the fixed actions) on the signed-in
// default session (widget-feed.js electronRequest: our host only, no
// redirects followed). Kept for a minute, as the server keeps it; the
// island filters it as the person types. Only plain strings reach the page
// (sanitizeMenu); the bots' HTML faces are dropped.
//
//   createComposerMenuFetcher({ request, now }) → () → Promise<menu | null>
//
// request is injected so the rules are testable without Electron
// (test/slash-menu.test.js).

const { sanitizeMenu } = require('./slash-menu')

const PATH = '/composer/menu'
const TTL_MS = 60_000

function createComposerMenuFetcher ({ request, now = Date.now, ttlMs = TTL_MS } = {}) {
  let cached = null
  let at = 0
  let inflight = null
  return function fetchComposerMenu () {
    if (cached && now() - at < ttlMs) return Promise.resolve(cached)
    if (inflight) return inflight
    inflight = Promise.resolve()
      .then(() => request({ method: 'GET', path: PATH }))
      .catch(() => null)
      .then((res) => {
        inflight = null
        const menu = res && res.status === 200 ? sanitizeMenu(res.json) : null
        if (menu) { cached = menu; at = now() }
        return menu
      })
    return inflight
  }
}

module.exports = { createComposerMenuFetcher, COMPOSER_MENU_PATH: PATH }
