'use strict'

// The audio of a Manager voice memo (voice-memo-view.js), fetched by main
// for the island and quick chat. Their windows have neither the web
// session's cookie nor a CSP that allows remote media, so the page asks by
// message id, main looks the url up in the conversation it validated, and
// fetches it here: the default session (the signed-in cookie), our own
// host only, no redirects followed, audio only, size-capped.
//
//   createAudioFetcher({ net, session, isAppUrl }) → (url) → Promise<{ bytes, type } | null>
//   audioType(contentType) → 'audio/mpeg' | null
//
// net / session are injected so the rules are testable without Electron
// (test/voice-memo.test.js).

const MAX_AUDIO_BYTES = 25 * 1024 * 1024
const TIMEOUT_MS = 60_000

function audioType (value) {
  const type = String(Array.isArray(value) ? value[0] : value || '').split(';')[0].trim().toLowerCase()
  return /^audio\/[a-z0-9.+-]{1,40}$/.test(type) ? type : null
}

function createAudioFetcher ({ net, session, isAppUrl, maxBytes = MAX_AUDIO_BYTES, timeoutMs = TIMEOUT_MS } = {}) {
  return function fetchAudio (url) {
    let parsed
    try { parsed = new URL(url) } catch { return Promise.resolve(null) }
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password || !isAppUrl(parsed.toString())) return Promise.resolve(null)
    return new Promise((resolve) => {
      let settled = false
      let req = null
      const done = (value) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve(value)
      }
      const timer = setTimeout(() => { try { req && req.abort() } catch {} done(null) }, timeoutMs)
      try {
        req = net.request({ method: 'GET', url: parsed.toString(), session: session.defaultSession, useSessionCookies: true, redirect: 'manual' })
      } catch {
        done(null)
        return
      }
      req.setHeader('Accept', 'audio/mpeg, audio/*')
      req.setHeader('X-CMA-Desktop', '1')
      req.on('redirect', () => { try { req.abort() } catch {} done(null) })
      req.on('error', () => done(null))
      req.on('abort', () => done(null))
      req.on('response', (res) => {
        const type = audioType(res.headers && res.headers['content-type'])
        if (res.statusCode !== 200 || !type) {
          try { req.abort() } catch {}
          done(null)
          return
        }
        const chunks = []
        let size = 0
        res.on('data', (chunk) => {
          size += chunk.length
          if (size > maxBytes) {
            try { req.abort() } catch {}
            done(null)
            return
          }
          chunks.push(chunk)
        })
        res.on('end', () => {
          const buffer = Buffer.concat(chunks)
          done({ bytes: new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength), type })
        })
        res.on('error', () => done(null))
      })
      req.end()
    })
  }
}

module.exports = { createAudioFetcher, audioType, MAX_AUDIO_BYTES }
