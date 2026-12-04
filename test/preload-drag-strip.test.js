const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

// The preload's full-width drag strip keeps a chromeless window movable on
// pages with no title bar of their own. A page that draws one (the Rails app
// shell's .desktop-titlebar) gets no strip: the strip sat over the page's
// top-bar controls and swallowed their clicks. The preload runs sandboxed, so
// it runs here in a bare context with Electron and the DOM stubbed in.

const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'preload.js'), 'utf8')

function runPreload ({ ownTitlebar, existingStrip = false }) {
  const appended = []
  let strip = existingStrip ? { id: 'cfa-desktop-drag-strip', isConnected: true, removed: false, remove () { this.removed = true; this.isConnected = false }, setAttribute () {} } : null
  const body = {
    lastElementChild: null,
    querySelector: (sel) => (sel === '.desktop-titlebar' && ownTitlebar ? {} : null),
    appendChild (el) { appended.push(el); el.isConnected = true; this.lastElementChild = el },
  }
  const context = {
    require: () => ({
      contextBridge: { exposeInMainWorld () {} },
      ipcRenderer: { sendSync: () => ({ chromeless: true, titleBarHeight: 40, captions: 'left' }), on () {}, invoke () {} },
    }),
    location: { protocol: 'https:', hostname: 'example.test' },
    window: { addEventListener () {} },
    Date,
    document: {
      readyState: 'complete',
      documentElement: { dataset: {}, appendChild () {} },
      head: { appendChild () {} },
      body,
      getElementById: (id) => (id === 'cfa-desktop-drag-strip' ? strip : null),
      createElement: () => ({ setAttribute () {}, isConnected: false }),
      addEventListener () {},
    },
  }
  vm.runInNewContext(source, context)
  return { appended, strip }
}

test('a page with no title bar of its own gets the drag strip', () => {
  const { appended } = runPreload({ ownTitlebar: false })
  assert.ok(appended.some((el) => el.id === 'cfa-desktop-drag-strip'))
})

test('a page that draws its own title bar gets no strip over its top bar', () => {
  const { appended } = runPreload({ ownTitlebar: true })
  assert.ok(!appended.some((el) => el.id === 'cfa-desktop-drag-strip'))
})

test('a strip left from an earlier page is taken away once the page draws its own', () => {
  const { strip } = runPreload({ ownTitlebar: true, existingStrip: true })
  assert.equal(strip.removed, true)
})
