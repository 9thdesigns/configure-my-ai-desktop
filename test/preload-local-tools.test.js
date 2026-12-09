const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

// window.cmaiDesktop.localTools: the site's account menu reads and flips the
// local computer tools switch through it. The preload runs sandboxed, so it
// runs here in a bare context with Electron and the DOM stubbed in.

const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'preload.js'), 'utf8')

function runPreload () {
  const exposed = {}
  const invoked = []
  const context = {
    require: () => ({
      contextBridge: { exposeInMainWorld: (name, api) => { exposed[name] = api } },
      ipcRenderer: {
        sendSync: () => ({ chromeless: true, appHost: 'example.test', titleBarHeight: 40, version: '0.0.0', platform: 'darwin' }),
        on () {},
        send () {},
        invoke: (channel, ...args) => { invoked.push([channel, ...args]); return Promise.resolve({ enabled: args[0] !== false }) },
      },
    }),
    location: { protocol: 'https:', hostname: 'example.test' },
    window: { addEventListener () {} },
    document: { readyState: 'complete', documentElement: { dataset: {}, appendChild () {} }, head: null, body: null, getElementById: () => null, createElement: () => ({}), addEventListener () {} },
  }
  vm.runInNewContext(source, context)
  return { exposed, invoked }
}

test('cmaiDesktop.localTools reads and sets the switch over its own channels', async () => {
  const { exposed, invoked } = runPreload()
  const api = exposed.cmaiDesktop && exposed.cmaiDesktop.localTools
  assert.ok(api, 'localTools is exposed')
  await api.get()
  await api.set(false)
  await api.set('yes')
  assert.deepEqual(invoked, [
    ['cfa:local-tools-get'],
    ['cfa:local-tools-set', false],
    ['cfa:local-tools-set', false], // anything but true is off
  ])
})

test('cmaiDesktop.agent.runtimeLogin sends the CLI id and the login, as strings, over its own channel', async () => {
  const { exposed, invoked } = runPreload()
  const api = exposed.cmaiDesktop.agent
  await api.runtimeLogin({ runtime: 'claude_code', profile: '9th' })
  await api.runtimeLogin()
  await api.signIn({ runtime: 'codex', profile: 'work' }) // the same call, by its first name
  assert.equal(typeof api.onRuntimeLogin, 'function')
  // Through JSON: the payloads are objects from the preload's own context.
  assert.deepEqual(JSON.parse(JSON.stringify(invoked)), [
    ['cfa:agent-runtime-login', { runtime: 'claude_code', profile: '9th' }],
    ['cfa:agent-runtime-login', { runtime: '', profile: '' }],
    ['cfa:agent-runtime-login', { runtime: 'codex', profile: 'work' }],
  ])
})

test('cmaiDesktop.agent.addRepo passes nothing on: the page cannot name a folder', async () => {
  const { exposed, invoked } = runPreload()
  await exposed.cmaiDesktop.agent.addRepo('/etc', { path: '/root' })
  assert.deepEqual(invoked, [['cfa:agent-add-repo']])
})
