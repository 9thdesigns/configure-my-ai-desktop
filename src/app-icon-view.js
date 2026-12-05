// Paints the Manager for the app icon (src/app-icon.js) and says when the
// face is on screen, picture loaded, so main can capture it.
(function () {
  const box = document.getElementById('face')
  window.cmaIcon.onPaint(({ manager, css }) => {
    if (css) window.CfaAvatar.applyCss(document, css)
    // At rest: the idle face, whatever the Manager is doing right now.
    const bot = { ...manager, mood: 'idle', state: 'idle', avatar: manager.avatar ? { ...manager.avatar, state: 'idle' } : manager.avatar }
    window.CfaAvatar.paint(box, bot)
    const img = box.querySelector('img')
    const ready = () => requestAnimationFrame(() => requestAnimationFrame(() => window.cmaIcon.ready()))
    if (img && !img.complete) {
      img.addEventListener('load', ready, { once: true })
      img.addEventListener('error', () => setTimeout(ready, 50), { once: true })
    } else {
      ready()
    }
  })
})()
