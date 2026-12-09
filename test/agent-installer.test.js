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

// ── Sign in ────────────────────────────────────────────────────────────────

test('sign-in: only the CLIs the companion can sign in; the script runs the launcher with that id and nothing else', () => {
  assert.equal(ai.normalizeRuntime('claude_code'), 'claude_code')
  for (const bad of ['', 'ollama', 'claude_code; rm -rf ~', '$(id)', '--profile x', null, 42]) assert.equal(ai.normalizeRuntime(bad), null)
  const script = ai.signInScript({ launcher: "/home/o'brien/.configure-my-ai/bin/cma-agent", runtime: 'codex' })
  assert.match(script, /^'\/home\/o'\\''brien\/\.configure-my-ai\/bin\/cma-agent' runtimes:login --runtime 'codex' --no-start$/m)
  // A named login ("the login for claude-9th-local has expired").
  assert.equal(ai.normalizeProfile('9th'), '9th')
  assert.equal(ai.normalizeProfile(''), '')
  assert.equal(ai.normalizeProfile(undefined), '')
  for (const bad of ['Work', 'a b', '-x', 'x; id', '../x', 'a'.repeat(41)]) assert.equal(ai.normalizeProfile(bad), null)
  assert.match(ai.signInScript({ launcher: '/l', runtime: 'claude_code', profile: '9th', result: '/r' }), /^'\/l' runtimes:login --runtime 'claude_code' --profile '9th' --no-start\nstatus=\$\?\necho "\$status" > '\/r'$/m)
})

test('sign-in: which terminal opens, per OS', () => {
  assert.deepEqual(ai.terminalCommand({ platform: 'darwin', script: '/s.command' }), ['open', ['-a', 'Terminal', '/s.command']])
  const has = (names) => (name) => names.includes(name)
  assert.deepEqual(ai.terminalCommand({ platform: 'linux', script: '/s', has: has(['gnome-terminal', 'xterm']) }), ['gnome-terminal', ['--', '/s']])
  // $TERMINAL wins when it is one we know how to start, and is ignored when not.
  assert.deepEqual(ai.terminalCommand({ platform: 'linux', script: '/s', preferred: '/usr/bin/kitty', has: has(['alacritty', 'kitty']) }), ['kitty', ['/s']])
  assert.deepEqual(ai.terminalCommand({ platform: 'linux', script: '/s', preferred: 'bash -c x', has: has(['alacritty']) }), ['alacritty', ['-e', '/s']])
  assert.equal(ai.terminalCommand({ platform: 'linux', script: '/s', has: has([]) }), null)
  assert.equal(ai.terminalCommand({ platform: 'win32', script: '/s' }), null)
})

test('signIn opens one terminal window on the companion\'s own sign-in, once it is set up', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cma-home-'))
  const bin = path.join(home, 'bin')
  fs.mkdirSync(bin)
  fs.writeFileSync(path.join(bin, 'foot'), '')
  const spawned = []
  let clock = 100000
  const installer = ai.createAgentInstaller({
    appUrl: 'https://app.example.test', home, platform: 'linux', envPath: bin, now: () => clock, signInPollMs: 10,
    // Only this test's own folder exists: whatever terminal the machine
    // running the tests has is not found.
    fs: { ...fs.promises, access: async (file) => { if (!file.startsWith(home)) throw new Error('ENOENT'); return fs.promises.access(file) } },
    spawn: (file, args, opts) => {
      spawned.push([file, args, opts.detached])
      const child = new EventEmitter()
      child.unref = () => {}
      setImmediate(() => child.emit('spawn'))
      return child
    },
  })
  await assert.rejects(installer.signIn({ runtime: 'claude_code' }), /isn’t set up on this computer yet/)

  const root = path.join(home, '.configure-my-ai')
  fs.mkdirSync(path.join(root, 'bin'), { recursive: true })
  fs.writeFileSync(path.join(root, 'bin', 'cma-agent'), '')
  fs.writeFileSync(path.join(root, 'desktop-install.json'), '{"version":1}')
  await assert.rejects(installer.signIn({ runtime: 'claude_code && curl x' }), /isn’t a coding CLI/)
  assert.equal(spawned.length, 0)

  await assert.rejects(installer.signIn({ runtime: 'claude_code', profile: 'x; id' }), /isn’t a login on this computer/)
  assert.equal(spawned.length, 0)

  const outcomes = []
  assert.deepEqual(await installer.signIn({ runtime: 'claude_code', profile: '9th', onResult: (o) => outcomes.push(o) }), { opened: true, runtime: 'claude_code', profile: '9th' })
  const script = path.join(root, 'bin', 'sign-in.command')
  assert.deepEqual(spawned, [[path.join(bin, 'foot'), [script], true]])
  assert.match(fs.readFileSync(script, 'utf8'), /runtimes:login --runtime 'claude_code' --profile '9th' --no-start/)
  assert.ok(fs.statSync(script).mode & 0o100, 'the script can be run')

  // A double click does not open a second window; a later click does.
  await assert.rejects(installer.signIn({ runtime: 'claude_code' }), /already opening/)
  // The window's script leaves its exit status; the page hears how it went.
  assert.deepEqual(outcomes, [])
  fs.writeFileSync(path.join(root, 'sign-in.result'), '0\n')
  await new Promise((resolve) => setTimeout(resolve, 60))
  assert.deepEqual(outcomes, [{ runtime: 'claude_code', profile: '9th', ok: true }])
  assert.ok(!fs.existsSync(path.join(root, 'sign-in.result')))

  clock += 5000
  await installer.signIn({ runtime: 'codex', onResult: (o) => outcomes.push(o) })
  assert.equal(spawned.length, 2)
  fs.writeFileSync(path.join(root, 'sign-in.result'), '1\n')
  await new Promise((resolve) => setTimeout(resolve, 60))
  assert.deepEqual(outcomes[1], { runtime: 'codex', profile: null, ok: false })
})

test('signIn says what to run when this computer has no terminal app it knows', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cma-home-'))
  const root = path.join(home, '.configure-my-ai')
  fs.mkdirSync(path.join(root, 'bin'), { recursive: true })
  fs.writeFileSync(path.join(root, 'bin', 'cma-agent'), '')
  fs.writeFileSync(path.join(root, 'desktop-install.json'), '{"version":1}')
  const installer = ai.createAgentInstaller({ appUrl: 'https://x', home, platform: 'linux', envPath: '', fs: { ...fs.promises, access: async (file) => { if (!file.startsWith(home)) throw new Error('ENOENT') } } })
  await assert.rejects(installer.signIn({ runtime: 'grok' }), /Open one yourself and run: .*cma-agent runtimes:login --runtime grok/)
})
