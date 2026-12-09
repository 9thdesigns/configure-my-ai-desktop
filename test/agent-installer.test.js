const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { EventEmitter } = require('node:events')
const ai = require('../src/agent-installer')

// The companion as its archive unpacks: what tar "extracts" below.
const COMPANION = {
  'package.json': JSON.stringify({ name: '@configuremyai/cma-agent', version: '0.31.0' }),
  'bin/cma-agent.js': '#!/usr/bin/env node\n',
  'src/config.js': 'export const HOME = 1\n',
}

function writeTree (dir, files) {
  for (const [rel, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true })
    fs.writeFileSync(path.join(dir, rel), body)
  }
}

async function digestOf (files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cma-tree-'))
  writeTree(dir, files)
  return ai.treeDigest(dir)
}

// A spawn that plays the part of node, tar, the companion and systemctl, and
// records every command it was asked to run.
function fakeSpawn (calls, { pairExit = 0, archive = COMPANION, link = false } = {}) {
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
      if (name === 'tar') {
        const dir = args[args.indexOf('-C') + 1]
        writeTree(dir, archive)
        if (link) fs.symlinkSync('/etc/passwd', path.join(dir, 'src', 'extra'))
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

async function setup (opts = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cma-home-'))
  const nodeDir = path.join(home, 'fake-node')
  fs.mkdirSync(nodeDir)
  fs.writeFileSync(path.join(nodeDir, 'node'), '')
  const calls = []
  const fetched = []
  const installer = ai.createAgentInstaller({
    appUrl: 'https://app.example.test', home, platform: 'linux', arch: 'x64', hostname: 'test-box',
    envPath: nodeDir, shell: 'relative-shell', spawn: fakeSpawn(calls, opts),
    fetch: async (url) => { fetched.push(url); return { ok: true, arrayBuffer: async () => Buffer.from('archive') } },
    // The pin is the digest of the genuine companion, whatever the test's
    // archive then unpacks to.
    agentPin: { commit: 'c0ffee', version: opts.pinVersion || '0.31.0', treeSha256: await digestOf(COMPANION) },
  })
  return { home, calls, fetched, installer }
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
  const { home, calls, fetched, installer } = await setup()
  const first = await installer.install({ code: 'abcd-2345' })
  assert.equal(first.installed, true)
  assert.equal(first.paired, true)
  assert.equal(first.deviceId, '42')
  assert.equal(first.version, '0.31.0')
  // The companion is the pinned commit, unpacked by tar: npm is never run,
  // so nothing is fetched or scripted behind the check.
  assert.deepEqual(fetched, [ai.AGENT_TARBALL])
  assert.ok(!calls.some((c) => c[0] === 'npm'))
  const agentDir = path.join(home, '.configure-my-ai', 'npm', 'lib', 'node_modules', '@configuremyai', 'cma-agent')
  assert.ok(fs.existsSync(path.join(agentDir, 'bin', 'cma-agent.js')))
  assert.ok(!fs.existsSync(`${agentDir}.new`), 'no staging folder left behind')
  assert.equal(JSON.parse(fs.readFileSync(path.join(home, '.configure-my-ai', 'desktop-install.json'), 'utf8')).agent.commit, 'c0ffee')
  assert.ok(!calls.some((c) => c.includes('sudo')))
  assert.deepEqual(calls.find((c) => c[0] === 'cma-agent'), ['cma-agent', 'pair', 'ABCD-2345', '--server', 'https://app.example.test', '--name', 'test-box', '--no-start'])
  assert.ok(calls.some((c) => c.join(' ') === 'systemctl --user restart cma-agent.service'))
  assert.match(fs.readFileSync(path.join(home, '.config/systemd/user/cma-agent.service'), 'utf8'), /ExecStart=".*\/\.configure-my-ai\/bin\/cma-agent" start/)
  const again = await installer.install({ code: 'WXYZ-6789' })
  assert.equal(again.installed, true)
})

test('install refuses a bad code and reports a failed pairing in words', async () => {
  const { installer } = await setup({ pairExit: 1 })
  await assert.rejects(installer.install({ code: '$(touch x)' }), /doesn’t look right/)
  await assert.rejects(installer.install({ code: 'ABCD-2345' }), /Pairing didn’t work: That code has expired/)
})

test('uninstall removes what setup put there, keeps sign-in profiles', async () => {
  const { home, installer } = await setup()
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
  const { home, installer } = await setup()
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

test('the companion is one pinned commit, never whatever the branch holds', () => {
  assert.match(ai.AGENT_PIN.commit, /^[a-f0-9]{40}$/)
  assert.match(ai.AGENT_PIN.treeSha256, /^[a-f0-9]{64}$/)
  assert.equal(ai.AGENT_TARBALL, `https://github.com/9thdesigns/cma-agent/archive/${ai.AGENT_PIN.commit}.tar.gz`)
  assert.ok(!ai.AGENT_TARBALL.includes('HEAD'))
})

test('treeDigest: the same files give the same digest; a changed, added or renamed file does not; a symlink is refused', async () => {
  const base = await digestOf(COMPANION)
  assert.equal(await digestOf({ ...COMPANION }), base)
  assert.notEqual(await digestOf({ ...COMPANION, 'src/config.js': 'export const HOME = 2\n' }), base)
  assert.notEqual(await digestOf({ ...COMPANION, 'src/evil.js': '' }), base)
  const { 'src/config.js': moved, ...rest } = COMPANION
  assert.notEqual(await digestOf({ ...rest, 'src/config2.js': moved }), base)
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cma-tree-'))
  writeTree(dir, COMPANION)
  fs.symlinkSync('/etc/passwd', path.join(dir, 'link'))
  await assert.rejects(ai.treeDigest(dir), /unexpected entry: link/)
})

test('a download that is not the pinned companion is deleted and never run', async () => {
  for (const opts of [
    { archive: { ...COMPANION, 'bin/cma-agent.js': 'process.exit(1) // tampered\n' } },
    { archive: { ...COMPANION, 'src/extra.js': '' } },
    { link: true },
  ]) {
    const { home, calls, installer } = await setup(opts)
    await assert.rejects(installer.install({ code: 'ABCD-2345' }), /didn’t match what this app expects/)
    const root = path.join(home, '.configure-my-ai')
    const agentDir = path.join(root, 'npm', 'lib', 'node_modules', '@configuremyai', 'cma-agent')
    assert.ok(!fs.existsSync(agentDir) && !fs.existsSync(`${agentDir}.new`), 'nothing of it is kept')
    assert.ok(!fs.existsSync(path.join(root, 'cma-agent.tar.gz.download')))
    assert.ok(!calls.some((c) => c[0] === 'cma-agent' || c[0] === 'systemctl'), 'nothing was run or started')
    assert.equal((await installer.status()).installed, false)
  }
})

test('a companion that has updated itself past the pin is kept, not downgraded', async () => {
  const { home, fetched, installer } = await setup()
  await installer.install({ code: 'ABCD-2345' })
  const pkg = path.join(home, '.configure-my-ai', 'npm', 'lib', 'node_modules', '@configuremyai', 'cma-agent', 'package.json')
  fs.writeFileSync(pkg, JSON.stringify({ name: '@configuremyai/cma-agent', version: '0.32.4' }))
  const again = await installer.install({ code: 'WXYZ-6789' })
  assert.equal(again.version, '0.32.4')
  assert.equal(fetched.length, 1, 'no second download')
  assert.equal(ai.newerVersion('0.33.0', '0.33.0'), false)
  assert.equal(ai.newerVersion('0.9.0', '0.33.0'), false)
  assert.equal(ai.newerVersion('1.0.0', '0.33.0'), true)
  assert.equal(ai.newerVersion('latest', '0.33.0'), false)
})
