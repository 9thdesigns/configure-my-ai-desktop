'use strict'

// The island composer's actions menu (its "+"): what is in it, and what the
// composer shows about each outcome. Pure (test/island-actions.test.js); the
// controller in island-window.js runs them.
//
//   Screenshot ▸ Whole screen / This window / Select area
//                     — screen-share.js: the "Let Manager see your screen"
//                       switch, the macOS Screen Recording permission (and
//                       its one-time explainer), the "Viewing your screen"
//                       indicator; held for the Manager and sent with the
//                       next message as attachments[{ kind: 'screenshot' }],
//                       only while widget.json lists chat_attachments
//                       'screenshot'. Nothing is captured silently.
//   Record screen     — recorder.js; saved to ~/Movies/Configure My AI and
//                       kept there (the web app takes no video yet).
//   Share what's on screen with Manager
//                     — a Whole screen screenshot, sent at once.
//   Attach file       — the user picks files; they are staged (staged-files.js)
//                       and uploaded with the next message (multipart
//                       files[], widget-chat.js), shown as cards with their
//                       file names. Never a local path in the text. Files
//                       dropped or pasted into the composer join the same
//                       tray. Only while widget.json lists 'file'.
//   Voice note        — recorder.js (the microphone); kept, like recordings.
//   Open Manager in app

const os = require('node:os')
const path = require('node:path')

// The menu, in order. key: the letter that picks it while the menu is open
// (shown on the right of the row).
const MENU = Object.freeze([
  Object.freeze({ id: 'screenshot', label: 'Screenshot', key: 'S', icon: 'camera', submenu: Object.freeze([
    Object.freeze({ id: 'screenshot-display', label: 'Whole screen', key: 'W', icon: 'display' }),
    Object.freeze({ id: 'screenshot-window', label: 'This window', key: 'T', icon: 'window' }),
    Object.freeze({ id: 'screenshot-area', label: 'Select area', key: 'A', icon: 'crop' }),
  ]) }),
  Object.freeze({ id: 'record', label: 'Record screen', key: 'R', icon: 'record' }),
  Object.freeze({ id: 'share', label: 'Share what’s on screen with Manager', key: 'H', icon: 'share' }),
  Object.freeze({ id: 'attach', label: 'Attach file', key: 'F', icon: 'clip' }),
  Object.freeze({ id: 'voice', label: 'Voice note', key: 'V', icon: 'mic' }),
  Object.freeze({ id: 'open-app', label: 'Open Manager in app', key: 'O', icon: 'open' }),
])

const ACTION_IDS = Object.freeze(MENU.flatMap((item) => (item.submenu ? item.submenu.map((s) => s.id) : [item.id])))
const validAction = (id) => (ACTION_IDS.includes(id) ? id : null)
const SCREENSHOT_SOURCE = Object.freeze({ 'screenshot-display': 'display', 'screenshot-window': 'window', 'screenshot-area': 'area', share: 'display' })

// ~/Documents/report.pdf for a path under the home folder.
function shownPath (file, home = os.homedir()) {
  const p = String(file || '')
  if (home && (p === home || p.startsWith(home + path.sep))) return `~${p.slice(home.length)}`
  return p
}

const NOTICES = Object.freeze({
  no_screenshots: 'Screenshots can’t be sent to the Manager yet.',
  recording_permission: 'Configure My AI needs Screen Recording permission to record. Turn it on in System Settings → Privacy & Security → Screen Recording.',
  voice_permission: 'Configure My AI needs microphone access for a voice note. Turn it on in System Settings → Privacy & Security → Microphone.',
  recording_failed: 'The recording didn’t start. Try again.',
  recording_busy: 'Already recording.',
  file_unreadable: 'That file can’t be attached.',
  no_files: 'Files can’t be sent to the Manager yet.',
})

// What the composer shows under the Manager's lines: the screenshot waiting
// to go, the staged files, a recording just saved, and one notice.
//   screenshot — { preview (data:image/jpeg), width, height, source } | null
//   files      — staged-files.js view: { files: [{ id, name, size, mime,
//                preview }], refusals: [{ name, reason }] } (the bytes stay
//                in main; never a path)
//   saved      — { kind, name, durationMs } | null
//   notice     — { message, settings?, turnOn? } | null
//   localTools — can the Manager ask to read files at all?
const THUMB = /^data:image\/(jpeg|png);base64,[A-Za-z0-9+/=]+$/
function attachmentsView ({ screenshot = null, files = null, saved = null, notice = null } = {}) {
  const preview = screenshot && typeof screenshot.preview === 'string' && /^data:image\/(jpeg|png);base64,[A-Za-z0-9+/=]+$/.test(screenshot.preview) ? screenshot.preview : null
  return {
    screenshot: screenshot ? { preview, width: Math.trunc(screenshot.width) || 0, height: Math.trunc(screenshot.height) || 0, source: screenshot.source === 'window' ? 'window' : 'display' } : null,
    files: (files && Array.isArray(files.files) ? files.files : []).map((f) => ({
      id: String(f.id), name: path.basename(String(f.name || 'file')), size: Math.max(0, Math.trunc(f.size) || 0),
      mime: String(f.mime || ''), preview: typeof f.preview === 'string' && THUMB.test(f.preview) ? f.preview : null,
    })),
    refusals: (files && Array.isArray(files.refusals) ? files.refusals : []).filter((r) => r && typeof r.reason === 'string').map((r) => ({ reason: r.reason.slice(0, 300) })),
    saved: saved ? { kind: saved.kind === 'voice' ? 'voice' : 'screen', name: String(saved.name || ''), durationMs: Math.max(0, Math.trunc(saved.durationMs) || 0) } : null,
    notice: notice && typeof notice.message === 'string' ? { message: notice.message.slice(0, 400), settings: Boolean(notice.settings), turnOn: Boolean(notice.turnOn) } : null,
  }
}

// A screen-share refusal (screen-share.js) as a notice.
function noticeFromRefusal (result) {
  if (!result || result.status !== 'refused') return null
  return { message: result.message, settings: Boolean(result.settingsUrl), turnOn: result.code === 'disabled' }
}

module.exports = { MENU, ACTION_IDS, validAction, SCREENSHOT_SOURCE, shownPath, NOTICES, attachmentsView, noticeFromRefusal }
