// A Manager reply as a voice memo, in the island and quick chat.
//
// A newer server marks a Manager reply the person asked to hear
// (docs/desktop-widget.md in the Rails app, messages → `voice_memo`):
//
//   voice_memo: { state: pending | ready | failed, transcript,
//                 audio_url (absolute, ready only), content_type, reason }
//
// Ready, the reply is an audio bubble instead of its words: play / pause,
// a seek bar, the time left, a speed button (1×, 1.25×, 1.5×, 2×) and the
// transcript folded under it. Pending, the words with "Making a voice
// memo…"; failed, the words with the reason, on one line. An older server
// sends no key and the reply is words, as before.
//
// The audio is never fetched by the page: the url needs the web session's
// cookie, which these windows don't have, and their CSP allows only blob:
// media. The page asks main for it by message id (`load`), and main fetches
// the url it validated (voice-memo.js) and hands back the bytes.
//
//   validVoiceMemo(input, { isAppUrl }) → main: { state, transcript, reason,
//                                         content_type, audio_url | null }
//   rendererVoiceMemo(memo)             → the same without the url
//   memoNode(memo, document, { load })  → the ready bubble (safe nodes only)
//   memoStatusNode(memo, document)      → the pending / failed line, or null
//   timeLabel(seconds)                  → "1:05"
//   SPEEDS
//
// Loaded by the widget and island pages (window.VoiceMemoView) and by node
// (widget-chat.js, island-composer.js; test/voice-memo.test.js).

(function (root, factory) {
  const api = factory()
  if (typeof module === 'object' && module.exports) module.exports = api
  else root.VoiceMemoView = api
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict'

  const STATES = Object.freeze(['pending', 'ready', 'failed'])
  const SPEEDS = Object.freeze([1, 1.25, 1.5, 2])
  const MAX_TRANSCRIPT = 12000
  const MAX_REASON = 300
  const MAX_URL = 2048
  const CONTENT_TYPE = /^audio\/[a-z0-9.+-]{1,40}$/i

  const clean = (value, max, keepLines = false) => {
    if (typeof value !== 'string') return ''
    // eslint-disable-next-line no-control-regex
    let s = value.replace(keepLines ? /[\u0000-\u0009\u000b-\u001f\u007f]+/g : /[\u0000-\u001f\u007f]+/g, ' ')
    s = keepLines ? s.replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim() : s.replace(/\s+/g, ' ').trim()
    return s.length <= max ? s : `${s.slice(0, max - 1)}…`
  }

  // The audio url as main may fetch it: https, our own host, no credentials
  // or fragment. Else null.
  function audioUrl (value, { isAppUrl = () => false } = {}) {
    if (typeof value !== 'string' || !value || value.length > MAX_URL || !isAppUrl(value)) return null
    let url
    try { url = new URL(value) } catch { return null }
    if (url.protocol !== 'https:' || url.username || url.password || url.hash) return null
    return url.toString()
  }

  function validVoiceMemo (input, { isAppUrl = () => false } = {}) {
    if (!input || typeof input !== 'object' || !STATES.includes(input.state)) return null
    const url = input.state === 'ready' ? audioUrl(input.audio_url, { isAppUrl }) : null
    // Ready without a url we may fetch: say so rather than draw a dead player.
    const state = input.state === 'ready' && !url ? 'failed' : input.state
    return {
      state,
      transcript: clean(input.transcript, MAX_TRANSCRIPT, true),
      reason: clean(input.reason, MAX_REASON) || (input.state === 'ready' && !url ? 'The voice memo couldn’t be loaded.' : ''),
      content_type: typeof input.content_type === 'string' && CONTENT_TYPE.test(input.content_type) ? input.content_type.toLowerCase() : 'audio/mpeg',
      audio_url: url,
    }
  }

  const rendererVoiceMemo = (memo) => (memo ? { state: memo.state, transcript: memo.transcript, reason: memo.reason } : null)

  function timeLabel (seconds) {
    const s = Math.max(0, Math.floor(Number(seconds) || 0))
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
  }

  const speedLabel = (speed) => `${speed}×`

  const ICON_PLAY = 'M5 3.5v9l7.5-4.5z'
  const ICON_PAUSE = 'M4.5 3.5h2.5v9H4.5zM9 3.5h2.5v9H9z'
  function icon (document, d) {
    const NS = 'http://www.w3.org/2000/svg'
    const svg = document.createElementNS(NS, 'svg')
    svg.setAttribute('viewBox', '0 0 16 16')
    svg.setAttribute('width', '14')
    svg.setAttribute('height', '14')
    svg.setAttribute('aria-hidden', 'true')
    const path = document.createElementNS(NS, 'path')
    path.setAttribute('d', d)
    path.setAttribute('fill', 'currentColor')
    svg.append(path)
    return svg
  }

  // The ready bubble. `load()` → Promise<{ bytes, type } | null>, asked on
  // the first play only; the audio then plays from a blob url.
  function memoNode (memo, document, { load = () => Promise.resolve(null), win = (typeof window !== 'undefined' ? window : null) } = {}) {
    const node = document.createElement('div')
    node.className = 'voice-memo'
    const player = document.createElement('div')
    player.className = 'voice-memo__player'

    const play = document.createElement('button')
    play.type = 'button'
    play.className = 'voice-memo__play'
    play.dataset.role = 'memo-play'
    play.setAttribute('aria-label', 'Play voice memo')
    play.append(icon(document, ICON_PLAY))

    const seek = document.createElement('input')
    seek.type = 'range'
    seek.className = 'voice-memo__seek'
    seek.dataset.role = 'memo-seek'
    seek.min = '0'
    seek.max = '1000'
    seek.step = '1'
    seek.value = '0'
    seek.setAttribute('aria-label', 'Position')

    const time = document.createElement('span')
    time.className = 'voice-memo__time'
    time.dataset.role = 'memo-time'
    time.textContent = 'Voice memo'

    const speed = document.createElement('button')
    speed.type = 'button'
    speed.className = 'voice-memo__speed'
    speed.dataset.role = 'memo-speed'
    speed.textContent = speedLabel(SPEEDS[0])
    speed.setAttribute('aria-label', 'Playback speed 1×')

    player.append(play, seek, time, speed)
    node.append(player)

    const error = document.createElement('div')
    error.className = 'voice-memo__error'
    error.setAttribute('role', 'alert')
    error.hidden = true
    node.append(error)

    if (memo.transcript) {
      const details = document.createElement('details')
      details.className = 'voice-memo__transcript'
      const summary = document.createElement('summary')
      summary.textContent = 'Transcript'
      const text = document.createElement('div')
      text.className = 'voice-memo__text'
      text.dataset.selectable = ''
      text.textContent = memo.transcript
      details.append(summary, text)
      node.append(details)
    }

    let audio = null
    let loading = null
    let speedIndex = 0
    let seeking = false

    const setPlaying = (on) => {
      play.replaceChildren(icon(document, on ? ICON_PAUSE : ICON_PLAY))
      play.setAttribute('aria-label', on ? 'Pause voice memo' : 'Play voice memo')
      node.classList.toggle('is-playing', on)
    }
    const paintTime = () => {
      if (!audio || !Number.isFinite(audio.duration) || audio.duration <= 0) return
      time.textContent = `-${timeLabel(audio.duration - audio.currentTime)}`
      if (!seeking) seek.value = String(Math.round((audio.currentTime / audio.duration) * 1000))
    }
    const fail = (text) => {
      error.textContent = text
      error.hidden = false
      play.disabled = false
      node.classList.remove('is-loading')
    }

    function ensureAudio () {
      if (audio) return Promise.resolve(audio)
      if (loading) return loading
      node.classList.add('is-loading')
      play.disabled = true
      loading = Promise.resolve(load()).catch(() => null).then((data) => {
        loading = null
        if (!data || !data.bytes || !win || typeof win.Blob !== 'function') {
          fail('Couldn’t load this voice memo. Try again, or open in app.')
          return null
        }
        const blob = new win.Blob([data.bytes], { type: data.type || 'audio/mpeg' })
        const el = document.createElement('audio')
        el.preload = 'auto'
        el.src = win.URL.createObjectURL(blob)
        el.playbackRate = SPEEDS[speedIndex]
        el.addEventListener('loadedmetadata', paintTime)
        el.addEventListener('timeupdate', paintTime)
        el.addEventListener('play', () => setPlaying(true))
        el.addEventListener('pause', () => setPlaying(false))
        el.addEventListener('ended', () => { setPlaying(false); seek.value = '1000' })
        el.addEventListener('error', () => fail('Couldn’t play this voice memo.'))
        audio = el
        node.classList.remove('is-loading')
        play.disabled = false
        error.hidden = true
        return el
      })
      return loading
    }

    play.addEventListener('click', async () => {
      const el = await ensureAudio()
      if (!el) return
      if (el.paused) {
        if (el.ended) el.currentTime = 0
        Promise.resolve(el.play()).catch(() => fail('Couldn’t play this voice memo.'))
      } else {
        el.pause()
      }
    })
    seek.addEventListener('input', () => { seeking = true })
    seek.addEventListener('change', async () => {
      seeking = false
      const el = await ensureAudio()
      if (!el || !Number.isFinite(el.duration)) return
      el.currentTime = (Number(seek.value) / 1000) * el.duration
      paintTime()
    })
    speed.addEventListener('click', () => {
      speedIndex = (speedIndex + 1) % SPEEDS.length
      const rate = SPEEDS[speedIndex]
      speed.textContent = speedLabel(rate)
      speed.setAttribute('aria-label', `Playback speed ${speedLabel(rate)}`)
      if (audio) audio.playbackRate = rate
    })
    return node
  }

  // Pending: "Making a voice memo…"; failed: the reason. Under the words.
  function memoStatusNode (memo, document) {
    if (!memo || memo.state === 'ready') return null
    const line = document.createElement('div')
    line.className = `voice-memo-status is-${memo.state}`
    line.dataset.role = 'memo-status'
    if (memo.state === 'pending') {
      line.setAttribute('role', 'status')
      line.textContent = 'Making a voice memo…'
    } else {
      line.textContent = memo.reason ? `No voice memo: ${memo.reason}` : 'The voice memo couldn’t be made.'
    }
    return line
  }

  return { validVoiceMemo, rendererVoiceMemo, audioUrl, memoNode, memoStatusNode, timeLabel, SPEEDS, STATES }
})
