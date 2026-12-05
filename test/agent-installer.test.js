const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { EventEmitter } = require('node:events')
const ai = require('../src/agent-installer')

// A spawn that plays the part of node, npm, the companion and systemctl, and
// records every command it was asked to run.
function fakeSpawn (calls, { pairExit = 0 } = {}) {
  return (file, args, opts) => {
    calls.push([path.basename(file), ...args])
    const child = new EventEmitter()
    child.stdout = new EventEmitter()
    child.stderr = new EventEmitter()
    child.kill = () => {}
    child.unref = () => {}
    setImmediate(() => {
      let code = 0
      const name = path.basename(file)
      if (name === 'node' && args[0] === '--version') child.stdout.emit('data', 'v22.1.0\n')
      if (name === 'npm') {
        const prefix = args[args.indexOf('--prefix') + 1]
        const dir = path.join(prefix, 'lib', 'node_modules', '@configuremyai', 'cma-agent')
        fs.mkdirSync(path.join(dir, 'bin'), { recursive: true })
        fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: '@configuremyai/cma-agent', version: '0.31.0' }))
      }
      if (name === 'cma-agent' && args[0] === 'pair') {
        code = pairExit
        if (code) child.stderr.emit('data', '✗ That code has expired.\n')
        else fs.writeFileSync(path.join(path.dirname(path.dirname(file)), 'config.json'), JSON.stringify({ token: 't', device_id: 42 }))
      }
      child.emit('close', code)
    })
    return child
  }
}

function setup (opts) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cma-home-'))
  const nodeDir = path.join(home, 'fake-node')
  fs.mkdirSync(nodeDir)
  fs.writeFileSync(path.join(nodeDir, 'node'), '')
  const calls = []
  const installer = ai.createAgentInstaller({
    appUrl: 'https://app.example.test', home, platform: 'linux', arch: 'x64', hostname: 'test-box',
    envPath: nodeDir, shell: 'relative-shell', spawn: fakeSpawn(calls, opts),
  })
  return { home, calls, installer }
}

test('pure helpers: code format, node versions, checksums, platforms', () => {
  assert.equal(ai.normalizeCode(' abcd-2345 '), 'ABCD-2345')
  assert.equal(ai.normalizeCode('ABCD2345'), 'ABCD2345')
  assert.equal(ai.normalizeCode('rm -rf /'), null)
  assert.equal(ai.nodeMajor('v22.3.1'), 22)
  assert.equal(ai.nodeDistName('darwin', 'arm64'), `node-${ai.NODE_VERSION}-darwin-arm64`)
  assert.equal(ai.nodeDistName('win32', 'x64'), null)
  assert.equal(ai.shasumFor(`${'a'.repeat(64)}  node-x.tar.gz\n${'b'.repeat(64)}  node-y.tar.gz`, 'node-y.tar.gz'), 'b'.repeat(64))
  assert.equal(ai.isSupported('darwin'), true)
  assert.equal(ai.isSupported('win32'), false)
  assert.match(ai.launchdPlist({ launcher: '/Users/a&b/x', log: '/l' }), /a&amp;b/)
})

test('install: finds Node, installs under home, pairs, starts the login item; re-run is idempotent', async () => {
  const { home, calls, installer } = setup()
  const first = await installer.install({ code: 'abcd-2345' })
  assert.equal(first.installed, true)
  assert.equal(first.paired, true)
  assert.equal(first.deviceId, '42')
  assert.equal(first.version, '0.31.0')
  const npm = calls.find((c) => c[0] === 'npm')
  assert.ok(npm.includes(ai.AGENT_TARBALL) && npm.includes(path.join(home, '.configure-my-ai', 'npm')))
  assert.ok(!calls.some((c) => c.includes('sudo')))
  assert.deepEqual(calls.find((c) => c[0] === 'cma-agent'), ['cma-agent', 'pair', 'ABCD-2345', '--server', 'https://app.example.test', '--name', 'test-box', '--no-start'])
  assert.ok(calls.some((c) => c.join(' ') === 'systemctl --user restart cma-agent.service'))
  assert.match(fs.readFileSync(path.join(home, '.config/systemd/user/cma-agent.service'), 'utf8'), /ExecStart=".*\/\.configure-my-ai\/bin\/cma-agent" start/)
  const again = await installer.install({ code: 'WXYZ-6789' })
  assert.equal(again.installed, true)
})

test('install refuses a bad code and reports a failed pairing in words', async () => {
  const { installer } = setup({ pairExit: 1 })
  await assert.rejects(installer.install({ code: '$(touch x)' }), /doesn’t look right/)
  await assert.rejects(installer.install({ code: 'ABCD-2345' }), /Pairing didn’t work: That code has expired/)
})

test('uninstall removes what setup put there, keeps sign-in profiles', async () => {
  const { home, installer } = setup()
  await installer.install({ code: 'ABCD-2345' })
  const profiles = path.join(home, '.configure-my-ai', 'claude-profiles')
  fs.mkdirSync(profiles)
  const after = await installer.uninstall()
  assert.equal(after.installed, false)
  assert.equal(after.paired, false)
  assert.ok(!fs.existsSync(path.join(home, '.configure-my-ai', 'npm')))
  assert.ok(!fs.existsSync(path.join(home, '.config/systemd/user/cma-agent.service')))
  assert.ok(fs.existsSync(profiles))
})

test('Windows is behind the platform check', async () => {
  const installer = ai.createAgentInstaller({ appUrl: 'https://x', platform: 'win32', home: os.tmpdir() })
  assert.equal((await installer.status()).supported, false)
  await assert.rejects(installer.install({ code: 'ABCD-2345' }), /Windows/)
})

test('a detached agent is stopped as a process group, so an updated build under its wrapper stops too', async () => {
  const { home, installer } = setup()
  await installer.install({ code: 'abcd-2345' })
  fs.writeFileSync(path.join(home, '.configure-my-ai', 'agent.pid'), '4242')
  const kills = []
  const realKill = process.kill
  process.kill = (pid, signal) => { kills.push([pid, signal]) }
  try {
    await installer.uninstall()
  } finally {
    process.kill = realKill
  }
  assert.deepEqual(kills.find(([pid]) => Math.abs(pid) === 4242), [-4242, 'SIGTERM'])
})
