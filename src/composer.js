'use strict'

// The one composer's behaviour, shared by every composer this app draws
// itself (the widget's quick chat, the island's Manager composer); its look
// is composer.css. The web app's Code composer
// (configure-my-ai, code/sessions/_composer):
//
//   * at rest it is ONE line: [+] · field · tray, the field not wrapping
//     (a long placeholder fades out at the right);
//   * once the text would wrap (or has a line break) the field moves to its
//     own full-width row above the controls and the shell grows, over 240ms;
//     the field grows with its text up to its cap (--composer-field-max),
//     then scrolls;
//   * emptied, or short enough to fit the one line again, it goes back.
//
// CmaComposer.attach(textarea, { onResize }) wires one field; it returns
// { sync } to call after setting the value from script. onResize runs after
// every change of size (and again when the 240ms grow ends), so a page that
// sizes its window to its content (the island) can follow it.
//
// CmaComposer.sendColour(colour) picks the send disc's fill from a bot's
// colour (a hex), or null for the shared accent.

;(function () {
  const GROW_MS = 240
  const HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i

  let canvas = null
  function textWidth (text, style) {
    canvas = canvas || document.createElement('canvas')
    const ctx = canvas.getContext('2d')
    ctx.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`
    return ctx.measureText(text).width
  }

  const reducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches

  function attach (field, { onResize = () => {} } = {}) {
    const pill = field.closest('.composer-pill')
    let restWidth = 0 // the field's width on the one-line row, padding included
    let growth = null

    const multiline = () => pill.classList.contains('is-multiline')

    function setMode (next) {
      if (next === multiline()) return false
      if (next) restWidth = field.clientWidth
      pill.classList.toggle('is-multiline', next)
      field.setAttribute('wrap', next ? 'soft' : 'off')
      return true
    }

    function fitsOneLine () {
      const value = field.value
      if (!value) return true
      if (value.includes('\n')) return false
      if (!multiline()) return field.scrollWidth <= field.clientWidth
      const style = getComputedStyle(field)
      const pad = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight)
      return textWidth(value, style) + pad <= restWidth - 1
    }

    function sync () {
      const before = pill.offsetHeight
      const toggled = setMode(!fitsOneLine())
      field.style.height = 'auto'
      if (multiline()) field.style.height = `${field.scrollHeight}px`
      else field.style.removeProperty('height')
      const after = pill.offsetHeight
      if (toggled && before !== after && !reducedMotion() && typeof pill.animate === 'function') {
        if (growth) growth.cancel()
        pill.classList.add('is-growing')
        growth = pill.animate([{ height: `${before}px` }, { height: `${after}px` }], { duration: GROW_MS, easing: 'ease' })
        const done = growth
        done.finished.then(() => {
          if (growth !== done) return
          growth = null
          pill.classList.remove('is-growing')
          onResize()
        }, () => { if (growth === done) { growth = null; pill.classList.remove('is-growing') } })
      }
      onResize()
    }

    field.setAttribute('wrap', 'off')
    field.addEventListener('input', sync)
    return { sync }
  }

  function sendColour (colour) {
    return typeof colour === 'string' && HEX.test(colour.trim()) ? colour.trim() : null
  }

  // Paint the send disc in a bot's colour (or the shared accent).
  function paintSend (pill, colour) {
    if (!pill) return
    const c = sendColour(colour)
    if (c) pill.style.setProperty('--composer-send-bg', c)
    else pill.style.removeProperty('--composer-send-bg')
  }

  const api = { attach, sendColour, paintSend, GROW_MS }
  if (typeof window !== 'undefined') window.CmaComposer = api
  if (typeof module !== 'undefined' && module.exports) module.exports = api
})()
