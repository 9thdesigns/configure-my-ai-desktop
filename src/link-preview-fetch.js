'use strict'

// A link's preview for the island and quick chat (link-previews.js), asked
// of the server by main: their pages have no network access and no cookies,
// so the page names the URL and main calls GET /mobile-api/link_preview on
// the signed-in default session (widget-feed.js electronRequest: our host
// only, no redirects followed, size- and time-capped). The server does the
// SSRF-fenced, cached fetch of the page itself (LinkPreviews::Unfurler).
//
//   createLinkPreviewFetcher({ request }) → (url) → Promise<answer>
//     { status: 200, data }  a card or chip (data is the server's JSON)
//     { status: 204 }        nothing to show (kept for the page's life)
//     null                   no answer worth keeping (429, 5xx, signed out,
//                            offline): the page tries again later
//
// request is injected so the rules are testable without Electron
// (test/link-previews.test.js).

const PATH = '/mobile-api/link_preview'
const MAX_URL = 2048
const TIMEOUT_MS = 10_000

function createLinkPreviewFetcher ({ request, timeoutMs = TIMEOUT_MS } = {}) {
  return async function fetchLinkPreview (url) {
    if (typeof url !== 'string' || url.length > MAX_URL || !/^https?:\/\/[^/\s]/i.test(url) || /\s/.test(url)) return null
    let res
    try {
      res = await request({ method: 'GET', path: `${PATH}?url=${encodeURIComponent(url)}`, timeoutMs })
    } catch {
      return null
    }
    if (!res) return null
    if (res.status === 204) return { status: 204 }
    if (res.status === 200 && res.json && typeof res.json === 'object' && !Array.isArray(res.json)) return { status: 200, data: res.json }
    return null
  }
}

module.exports = { createLinkPreviewFetcher, LINK_PREVIEW_PATH: PATH }
