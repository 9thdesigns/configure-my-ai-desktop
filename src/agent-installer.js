'use strict'

// "Set up this computer": install the cma-agent companion, pair it, and keep
// it running, without the user ever opening a terminal.
//
// Everything goes under the user's home folder, and nothing asks for an admin
// password:
//
//   ~/.configure-my-ai/                the companion's own folder (config.json,
//                                      sign-in profiles); it already lives here
//   ~/.configure-my-ai/node/           Node.js, only when this computer has no
//                                      Node 20 or newer: the official build
//                                      from nodejs.org, checked against its
//                                      published SHA-256
//   ~/.configure-my-ai/npm/            npm's global prefix for the companion
//                                      and the coding CLIs it installs later,
//                                      so neither ever needs sudo
//   ~/.configure-my-ai/bin/cma-agent   a small launcher with the PATH above
//   ~/.configure-my-ai/logs/agent.log  what the companion prints
//   ~/.configure-my-ai/desktop-install.json   what this module put where
//
// plus one login item so the companion starts with the computer: a launchd
// agent on macOS (~/Library/LaunchAgents), a systemd user unit on Linux
// (~/.config/systemd/user). Windows is behind the platform check below: the
// page offers the terminal steps there.
//
// Running it again is safe: it re-checks Node, reinstalls the newest
// companion over the old one, rewrites the launcher and the login item, and
// pairs again with the fresh code. Uninstall removes all of the above except
// the sign-in profiles, which belong to the coding CLIs, not to us.
//
// The commands are written out here, never taken from the page: the page
// supplies a pairing code (checked against its format) and, for signIn, the
// id of a coding CLI (checked against the list below), and nothing else.
// main.js asks for the user's approval first, on the local-tools card.
//
// signIn is the one step that needs the user's own hands: the coding CLI's
// sign-in is the vendor's interactive screen, so the app opens a terminal
// window already running it. The Devices page used to print the command
// instead (`cma-agent runtimes:login --runtime …`), and a companion set up
// from the app is not on the user's PATH, so typing it found nothing.

const fsp = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const crypto = require('node:crypto')
const { spawn: nodeSpawn } = require('node:child_process')

const SUPPORTED_PLATFORMS = Object.freeze(['darwin', 'linux'])
const NODE_MIN_MAJOR = 20
// The Node.js LTS fetched when the computer has none. Pinned rather than
// "latest" so a bad release upstream cannot reach a setup; bumped by hand.
const NODE_VERSION = 'v24.23.0'
const NODE_DIST = 'https://nodejs.org/dist'
// The companion's public mirror, as a tarball: npm installs it without git,
// which a Mac without the Xcode tools does not have.
const AGENT_TARBALL = 'https://github.com/9thdesigns/cma-agent/archive/HEAD.tar.gz'
const AGENT_PACKAGE = '@configuremyai/cma-agent'
const LAUNCHD_LABEL = 'com.configuremyai.cma-agent'
const SYSTEMD_UNIT = 'cma-agent.service'
// XXXX-XXXX from the server; the dash is optional, the companion accepts both.
const PAIRING_CODE = /^[A-Z0-9]{4}-?[A-Z0-9]{4}$/

// The coding CLIs whose sign-in the companion can drive (the runtimes in its
// src/runtimes with a loginArgs; Gemini, Ollama and the rest have none). An
// id not on this list never reaches a command line.
const SIGN_IN_RUNTIMES = Object.freeze(['claude_code', 'codex', 'cursor', 'grok'])
// A second window within this long is a double click, or a page in a loop.
const SIGN_IN_GAP_MS = 3000
// A login's name on this computer, as the companion slugs it (its
// src/config.js slugify): "9th", "work", "default".
const PROFILE_SLUG = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/
// How often, and for how long, the window's outcome is looked for.
const SIGN_IN_POLL_MS = 2000
const SIGN_IN_WAIT_MS = 15 * 60 * 1000

const STEP_TIMEOUT_MS = 10 * 60 * 1000
// tar, launchctl and systemctl, whatever PATH the app was opened with.
const SYSTEM_PATH = '/usr/bin:/bin:/usr/sbin:/sbin'

// ── Pure helpers (tested) ──────────────────────────────────────────────────

function isSupported (platform) {
  return SUPPORTED_PLATFORMS.includes(platform)
}

function unsupportedMessage (platform) {
  return platform === 'win32'
    ? 'Setting up this computer from the app is coming to Windows. For now, use the steps on the Devices page.'
    : 'Setting up this computer from the app isn’t available on this system. Use the steps on the Devices page.'
}

function normalizeCode (code) {
  const value = String(code || '').trim().toUpperCase()
  return PAIRING_CODE.test(value) ? value : null
}

function normalizeRuntime (id) {
  const value = String(id || '').trim()
  return SIGN_IN_RUNTIMES.includes(value) ? value : null
}

// '' (no login named: the one unnamed work runs on) or a slug; null if not one.
function normalizeProfile (slug) {
  if (slug == null || slug === '') return ''
  const value = String(slug).trim()
  return PROFILE_SLUG.test(value) ? value : null
}

function nodeMajor (versionText) {
  const m = String(versionText || '').trim().match(/^v?(\d+)\.\d+\.\d+/)
  return m ? Number(m[1]) : null
}

function paths (home) {
  const root = path.join(home, '.configure-my-ai')
  return {
    root,
    nodeDir: path.join(root, 'node'),
    npmPrefix: path.join(root, 'npm'),
    binDir: path.join(root, 'bin'),
    launcher: path.join(root, 'bin', 'cma-agent'),
    signInScript: path.join(root, 'bin', 'sign-in.command'),
    signInResult: path.join(root, 'sign-in.result'),
    logs: path.join(root, 'logs'),
    log: path.join(root, 'logs', 'agent.log'),
    state: path.join(root, 'desktop-install.json'),
    config: path.join(root, 'config.json'),
    agentMain: path.join(root, 'npm', 'lib', 'node_modules', '@configuremyai', 'cma-agent', 'bin', 'cma-agent.js'),
    agentPackage: path.join(root, 'npm', 'lib', 'node_modules', '@configuremyai', 'cma-agent', 'package.json'),
    plist: path.join(home, 'Library', 'LaunchAgents', `${LAUNCHD_LABEL}.plist`),
    unit: path.join(home, '.config', 'systemd', 'user', SYSTEMD_UNIT),
  }
}

// Where a Node might already be. An app opened from the Dock gets a bare
// PATH, so the usual install locations are named outright.
function nodeCandidates ({ home, envPath = '', shellPath = '' }) {
  const dirs = [
    ...String(shellPath).split(':'),
    ...String(envPath).split(':'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
    '/usr/bin',
    path.join(home, '.volta', 'bin'),
    path.join(home, '.local', 'bin'),
    path.join(home, '.asdf', 'shims'),
  ].filter((d) => d && path.isAbsolute(d))
  return [...new Set(dirs)].map((d) => path.join(d, 'node'))
}

// The official build for this computer, e.g. node-v24.23.0-darwin-arm64.
function nodeDistName (platform, arch, version = NODE_VERSION) {
  const a = { arm64: 'arm64', x64: 'x64' }[arch]
  if (!a || !isSupported(platform)) return null
  return `node-${version}-${platform}-${a}`
}

function shasumFor (shasums, fileName) {
  for (const line of String(shasums).split('\n')) {
    const [sum, name] = line.trim().split(/\s+/)
    if (name === fileName && /^[a-f0-9]{64}$/.test(sum || '')) return sum
  }
  return null
}

// PATH for the companion: its own CLIs first, then Node, then where people's
// coding CLIs usually are, then whatever the login shell had.
function agentPath ({ home, nodeBin, npmPrefix, shellPath = '' }) {
  const dirs = [
    path.join(npmPrefix, 'bin'),
    nodeBin,
    path.join(home, '.local', 'bin'),
    path.join(home, '.claude', 'local'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
    ...String(shellPath).split(':'),
    '/usr/bin', '/bin', '/usr/sbin', '/sbin',
  ].filter((d) => d && path.isAbsolute(d) && !d.includes('"') && !d.includes('$') && !d.includes('`'))
  return [...new Set(dirs)].join(':')
}

const shQuote = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`
const xmlEscape = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

function launcherScript ({ nodeBin, pathValue, npmPrefix, agentMain, agentHome }) {
  return [
    '#!/bin/sh',
    '# Written by the Configure My AI desktop app ("Set up this computer").',
    '# Running setup again rewrites this file.',
    `PATH=${shQuote(pathValue)}`,
    `NPM_CONFIG_PREFIX=${shQuote(npmPrefix)}`,
    `CMA_AGENT_HOME=${shQuote(agentHome)}`,
    'CMA_AGENT_INSTALLED_BY=desktop',
    'export PATH NPM_CONFIG_PREFIX CMA_AGENT_HOME CMA_AGENT_INSTALLED_BY',
    `exec ${shQuote(path.join(nodeBin, 'node'))} ${shQuote(agentMain)} "$@"`,
    '',
  ].join('\n')
}

// What the sign-in window runs. --no-start: the companion is already running
// as the login item, and a second one in this window would fight it. The
// last lines are for someone who has never used a terminal: what happened,
// and that the window can go.
function signInScript ({ launcher, runtime, profile = '', result }) {
  return [
    '#!/bin/sh',
    '# Written by the Configure My AI desktop app ("Sign in" on the Devices page).',
    `${shQuote(launcher)} runtimes:login --runtime ${shQuote(runtime)}${profile ? ` --profile ${shQuote(profile)}` : ''} --no-start`,
    'status=$?',
    // The app reads this to tell the page how it went.
    ...(result ? [`echo "$status" > ${shQuote(result)}`] : []),
    'echo',
    'if [ "$status" -eq 0 ]; then',
    '  echo "Signed in. cma-agent is already running in the background: there is nothing else to run."',
    'else',
    '  echo "Sign-in did not finish. Close this window and choose Sign in again in Configure My AI."',
    'fi',
    'printf "Press Return to close this window. "',
    'read _',
    '',
  ].join('\n')
}

// Linux terminal apps, in the order tried, and how each takes a command.
// $TERMINAL (what Omarchy and most tiling setups export) goes first.
const LINUX_TERMINALS = Object.freeze([
  ['x-terminal-emulator', ['-e']],
  ['ghostty', ['-e']],
  ['alacritty', ['-e']],
  ['kitty', []],
  ['foot', []],
  ['wezterm', ['start', '--']],
  ['ptyxis', ['--']],
  ['kgx', ['-e']],
  ['gnome-terminal', ['--']],
  ['konsole', ['-e']],
  ['xfce4-terminal', ['-x']],
  ['xterm', ['-e']],
])

// [file, args] that opens a terminal window running `script`, or null when
// this computer has no terminal app we know. `has(name)` says whether a
// program is on the PATH. macOS: Terminal opens a .command file by itself.
function terminalCommand ({ platform, script, preferred = '', has = () => false }) {
  if (platform === 'darwin') return ['open', ['-a', 'Terminal', script]]
  if (platform !== 'linux') return null
  const known = new Map(LINUX_TERMINALS)
  const wanted = path.basename(String(preferred || ''))
  const order = [...(known.has(wanted) ? [wanted] : []), ...known.keys()]
  for (const name of order) {
    if (has(name)) return [name, [...known.get(name), script]]
  }
  return null
}

function launchdPlist ({ launcher, log }) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${LAUNCHD_LABEL}</string>
  <key>ProgramArguments</key>
  <array><string>${xmlEscape(launcher)}</string><string>start</string></array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>10</integer>
  <key>ProcessType</key><string>Background</string>
  <key>StandardOutPath</key><string>${xmlEscape(log)}</string>
  <key>StandardErrorPath</key><string>${xmlEscape(log)}</string>
</dict>
</plist>
`
}

function systemdUnit ({ launcher }) {
  return [
    '[Unit]',
    'Description=Configure My AI companion (cma-agent)',
    'After=network-online.target',
    '',
    '[Service]',
    `ExecStart="${launcher}" start`,
    'Restart=always',
    'RestartSec=10',
    '',
    '[Install]',
    'WantedBy=default.target',
    '',
  ].join('\n')
}

// The one sentence worth showing from a failed command's output.
function failureLine (tail, fallback) {
  const useful = tail.filter((l) => !/complete log of this run|^npm (?:error|ERR!) (?:code|errno)\b|^npm (?:error|ERR!)\s*$/i.test(l))
  const reason = [...useful].reverse().find((l) => /err|fail|not found|denied/i.test(l)) || useful.at(-1)
  return reason ? `${fallback}: ${reason}`.slice(0, 300) : fallback
}

// ── The installer ──────────────────────────────────────────────────────────

function createAgentInstaller ({
  appUrl,
  home = os.homedir(),
  platform = process.platform,
  arch = process.arch,
  uid = typeof process.getuid === 'function' ? process.getuid() : 0,
  hostname = os.hostname(),
  fetch = globalThis.fetch,
  spawn = nodeSpawn,
  fs = fsp,
  envPath = process.env.PATH || '',
  shell = process.env.SHELL || '/bin/zsh',
  terminal = process.env.TERMINAL || '',
  now = Date.now,
  signInPollMs = SIGN_IN_POLL_MS,
  signInWaitMs = SIGN_IN_WAIT_MS,
  log = () => {},
} = {}) {
  const p = paths(home)
  let busy = null
  let lastSignIn = 0

  // Run one fixed command. Resolves { code, out }; never throws for a
  // non-zero exit (the caller decides), rejects only when it cannot start.
  function run (file, args, { env, timeoutMs = STEP_TIMEOUT_MS, onLine } = {}) {
    return new Promise((resolve, reject) => {
      let child
      try {
        child = spawn(file, args, { stdio: ['ignore', 'pipe', 'pipe'], env: env || { ...process.env, PATH: [envPath, SYSTEM_PATH].filter(Boolean).join(':') } })
      } catch (error) {
        reject(error)
        return
      }
      const tail = []
      const take = (chunk) => {
        for (const raw of String(chunk).split(/\r?\n/)) {
          const line = raw.trim()
          if (!line) continue
          tail.push(line)
          if (tail.length > 20) tail.shift()
          if (onLine) onLine(line)
        }
      }
      child.stdout?.on('data', take)
      child.stderr?.on('data', take)
      const timer = setTimeout(() => child.kill('SIGTERM'), timeoutMs)
      child.on('error', (error) => { clearTimeout(timer); reject(error) })
      child.on('close', (code) => { clearTimeout(timer); resolve({ code: code ?? 1, tail }) })
    })
  }

  async function exists (file) {
    try { await fs.access(file); return true } catch { return false }
  }

  async function readJson (file) {
    try { return JSON.parse(await fs.readFile(file, 'utf8')) } catch { return null }
  }

  // The login shell's PATH, best effort and bounded: it is where nvm, asdf
  // and friends put Node. A shell that prints junk or hangs is ignored.
  async function loginShellPath () {
    if (!path.isAbsolute(shell)) return ''
    try {
      const { code, tail } = await run(shell, ['-lc', 'printf "%s\\n" "$PATH"'], { timeoutMs: 5000 })
      const last = tail.at(-1) || ''
      return code === 0 && /^\/[^\s]*$/.test(last) ? last : ''
    } catch { return '' }
  }

  async function nodeVersionAt (bin) {
    try {
      const { code, tail } = await run(bin, ['--version'], { timeoutMs: 10000 })
      return code === 0 ? (tail.at(-1) || '') : null
    } catch { return null }
  }

  // A Node 20+ already here, or ours from an earlier setup.
  async function findNode (shellPath) {
    const ours = path.join(p.nodeDir, 'bin', 'node')
    for (const bin of [...nodeCandidates({ home, envPath, shellPath }), ours]) {
      if (!(await exists(bin))) continue
      const version = await nodeVersionAt(bin)
      if ((nodeMajor(version) || 0) >= NODE_MIN_MAJOR) {
        return { bin: path.dirname(bin), version: version.trim(), source: bin === ours ? 'bundled' : 'system' }
      }
    }
    return null
  }

  async function download (url) {
    let response
    try {
      response = await fetch(url)
    } catch {
      throw new Error('Couldn’t reach nodejs.org to download Node.js. Check your internet connection and try again — or install Node.js 20 or newer from nodejs.org.')
    }
    if (!response.ok) throw new Error(`nodejs.org answered ${response.status}. Install Node.js 20 or newer from nodejs.org, then try again.`)
    return Buffer.from(await response.arrayBuffer())
  }

  // The official build, verified, unpacked into ~/.configure-my-ai/node.
  async function installNode (say) {
    const name = nodeDistName(platform, arch)
    if (!name) throw new Error(`There’s no Node.js build for this computer (${platform}-${arch}). Install Node.js 20 or newer from nodejs.org, then try again.`)
    const file = `${name}.tar.gz`
    say('Downloading Node.js…')
    const shasums = (await download(`${NODE_DIST}/${NODE_VERSION}/SHASUMS256.txt`)).toString('utf8')
    const expected = shasumFor(shasums, file)
    const archive = await download(`${NODE_DIST}/${NODE_VERSION}/${file}`)
    const actual = crypto.createHash('sha256').update(archive).digest('hex')
    if (!expected || expected !== actual) throw new Error('The Node.js download didn’t match its published checksum, so it wasn’t used. Try again.')

    say('Unpacking Node.js…')
    const staging = `${p.nodeDir}.new`
    const tmp = path.join(p.root, `${file}.download`)
    await fs.rm(staging, { recursive: true, force: true })
    await fs.mkdir(staging, { recursive: true })
    await fs.writeFile(tmp, archive)
    try {
      const { code, tail } = await run('tar', ['-xzf', tmp, '-C', staging, '--strip-components=1'], { timeoutMs: 120000 })
      if (code !== 0) throw new Error(failureLine(tail, 'Couldn’t unpack Node.js'))
    } finally {
      await fs.rm(tmp, { force: true })
    }
    await fs.rm(p.nodeDir, { recursive: true, force: true })
    await fs.rename(staging, p.nodeDir)
    const bin = path.join(p.nodeDir, 'bin')
    const version = await nodeVersionAt(path.join(bin, 'node'))
    if (!version) throw new Error('Node.js was downloaded but won’t start on this computer. Install Node.js 20 or newer from nodejs.org, then try again.')
    return { bin, version: version.trim(), source: 'bundled' }
  }

  function agentEnv (node, shellPath) {
    return {
      ...process.env,
      PATH: agentPath({ home, nodeBin: node.bin, npmPrefix: p.npmPrefix, shellPath }),
      NPM_CONFIG_PREFIX: p.npmPrefix,
      CMA_AGENT_INSTALLED_BY: 'desktop',
    }
  }

  async function installAgent (node, shellPath, say) {
    say('Installing cma-agent…')
    await fs.mkdir(p.npmPrefix, { recursive: true })
    const npm = path.join(node.bin, 'npm')
    const args = ['install', '-g', '--prefix', p.npmPrefix, '--no-fund', '--no-audit', '--loglevel=error', AGENT_TARBALL]
    let result
    try {
      result = await run(npm, args, { env: agentEnv(node, shellPath), onLine: say })
    } catch {
      throw new Error('npm didn’t start. Install Node.js 20 or newer from nodejs.org, then try again.')
    }
    if (result.code !== 0) throw new Error(failureLine(result.tail, 'cma-agent didn’t install'))
    const pkg = await readJson(p.agentPackage)
    if (!pkg || pkg.name !== AGENT_PACKAGE) throw new Error('cma-agent installed, but its files aren’t where they should be. Try again.')
    return pkg.version
  }

  async function writeLauncher (node, shellPath) {
    await fs.mkdir(p.binDir, { recursive: true })
    await fs.mkdir(p.logs, { recursive: true })
    const pathValue = agentPath({ home, nodeBin: node.bin, npmPrefix: p.npmPrefix, shellPath })
    await fs.writeFile(p.launcher, launcherScript({ nodeBin: node.bin, pathValue, npmPrefix: p.npmPrefix, agentMain: p.agentMain, agentHome: p.root }), { mode: 0o755 })
    await fs.chmod(p.launcher, 0o755)
  }

  async function pairWith (code, say) {
    say('Pairing this computer…')
    const { code: exit, tail } = await run(p.launcher, ['pair', code, '--server', appUrl, '--name', hostname, '--no-start'], { timeoutMs: 120000 })
    if (exit !== 0) {
      const line = [...tail].reverse().find((l) => l.startsWith('✗')) || ''
      throw new Error(line ? `Pairing didn’t work: ${line.replace(/^✗\s*/, '')}` : failureLine(tail, 'Pairing didn’t work'))
    }
  }

  // ── The login item ────────────────────────────────────────────────────────

  async function startService (say) {
    say('Starting cma-agent…')
    if (platform === 'darwin') {
      await fs.mkdir(path.dirname(p.plist), { recursive: true })
      await fs.writeFile(p.plist, launchdPlist({ launcher: p.launcher, log: p.log }))
      await run('launchctl', ['bootout', `gui/${uid}/${LAUNCHD_LABEL}`], { timeoutMs: 30000 }).catch(() => {})
      const { code, tail } = await run('launchctl', ['bootstrap', `gui/${uid}`, p.plist], { timeoutMs: 30000 })
      if (code !== 0) throw new Error(failureLine(tail, 'cma-agent installed but didn’t start'))
      return 'launchd'
    }
    await fs.mkdir(path.dirname(p.unit), { recursive: true })
    await fs.writeFile(p.unit, systemdUnit({ launcher: p.launcher }))
    const reload = await run('systemctl', ['--user', 'daemon-reload'], { timeoutMs: 30000 }).catch(() => ({ code: 1, tail: [] }))
    if (reload.code === 0) {
      await run('systemctl', ['--user', 'enable', SYSTEMD_UNIT], { timeoutMs: 30000 })
      const { code, tail } = await run('systemctl', ['--user', 'restart', SYSTEMD_UNIT], { timeoutMs: 30000 })
      if (code !== 0) throw new Error(failureLine(tail, 'cma-agent installed but didn’t start'))
      return 'systemd'
    }
    // No systemd user session (some minimal desktops): run it now, detached,
    // and let the app start it again at launch (ensureRunning).
    await fs.rm(p.unit, { force: true })
    await stopDetached()
    await startDetached()
    return 'detached'
  }

  async function startDetached () {
    const out = await fs.open(p.log, 'a')
    try {
      const child = spawn(p.launcher, ['start'], { detached: true, stdio: ['ignore', out.fd, out.fd] })
      child.on('error', () => {})
      child.unref()
      await fs.writeFile(path.join(p.root, 'agent.pid'), String(child.pid || ''))
    } finally {
      await out.close()
    }
  }

  async function stopDetached () {
    const pid = Number(await fs.readFile(path.join(p.root, 'agent.pid'), 'utf8').catch(() => ''))
    // The whole process group, not just the pid: after a self-update the
    // pid is a thin wrapper around the new build, and a cma-agent older than
    // 0.31.1 doesn't pass a stop on to it. Detached, the agent leads its own
    // group, so -pid reaches both.
    if (pid) {
      try { process.kill(-pid, 'SIGTERM') } catch { try { process.kill(pid, 'SIGTERM') } catch {} }
    }
    await fs.rm(path.join(p.root, 'agent.pid'), { force: true })
  }

  async function detachedAlive () {
    const pid = Number(await fs.readFile(path.join(p.root, 'agent.pid'), 'utf8').catch(() => ''))
    if (!pid) return false
    try { process.kill(pid, 0); return true } catch { return false }
  }

  async function stopService () {
    if (platform === 'darwin') {
      await run('launchctl', ['bootout', `gui/${uid}/${LAUNCHD_LABEL}`], { timeoutMs: 30000 }).catch(() => {})
      await fs.rm(p.plist, { force: true })
      return
    }
    await run('systemctl', ['--user', 'disable', '--now', SYSTEMD_UNIT], { timeoutMs: 30000 }).catch(() => {})
    await fs.rm(p.unit, { force: true })
    await run('systemctl', ['--user', 'daemon-reload'], { timeoutMs: 30000 }).catch(() => {})
    await stopDetached()
  }

  async function serviceRunning (service) {
    try {
      if (service === 'launchd') {
        const { code, tail } = await run('launchctl', ['print', `gui/${uid}/${LAUNCHD_LABEL}`], { timeoutMs: 10000 })
        return code === 0 && tail.some((l) => /state = running/.test(l))
      }
      if (service === 'systemd') {
        const { code } = await run('systemctl', ['--user', 'is-active', '--quiet', SYSTEMD_UNIT], { timeoutMs: 10000 })
        return code === 0
      }
      if (service === 'detached') return detachedAlive()
    } catch {}
    return false
  }

  // One install, pair or uninstall at a time: a second click is refused.
  function exclusive (fn) {
    if (busy) return Promise.reject(new Error('Setup is already running on this computer.'))
    busy = Promise.resolve().then(fn).finally(() => { busy = null })
    return busy
  }

  // ── The API main.js exposes ──────────────────────────────────────────────

  async function status () {
    if (!isSupported(platform)) return { supported: false, platform, message: unsupportedMessage(platform) }
    const state = await readJson(p.state)
    const pkg = await readJson(p.agentPackage)
    const config = await readJson(p.config)
    const installed = Boolean(state && pkg && (await exists(p.launcher)))
    return {
      supported: true,
      platform,
      busy: Boolean(busy),
      installed,
      version: installed ? pkg.version : null,
      paired: Boolean(config && config.token),
      deviceId: config && config.device_id != null ? String(config.device_id) : null,
      running: installed ? await serviceRunning(state.service) : false,
      node: state ? state.node : null,
      service: state ? state.service : null,
    }
  }

  // The whole setup. `progress(text)` is each step, for the page.
  function install ({ code, progress = () => {} } = {}) {
    return exclusive(async () => {
      if (!isSupported(platform)) throw new Error(unsupportedMessage(platform))
      const pairing = normalizeCode(code)
      if (!pairing) throw new Error('That pairing code doesn’t look right. Start again from the Devices page.')
      const say = (text) => { log(text); progress(String(text).slice(0, 180)) }

      await fs.mkdir(p.root, { recursive: true, mode: 0o700 })
      say('Looking for Node.js…')
      const shellPath = await loginShellPath()
      const node = (await findNode(shellPath)) || (await installNode(say))
      const agentVersion = await installAgent(node, shellPath, say)
      await writeLauncher(node, shellPath)
      await pairWith(pairing, say)
      const service = await startService(say)
      await fs.writeFile(p.state, JSON.stringify({
        version: 1, installedAt: new Date().toISOString(), agentVersion, service, node: { source: node.source, version: node.version, bin: node.bin },
      }, null, 2), { mode: 0o600 })
      say('Done.')
    }).then(status)
  }

  // Pair again with a new code, keeping the install (e.g. after Reconnect).
  function pair ({ code, progress = () => {} } = {}) {
    return exclusive(async () => {
      const pairing = normalizeCode(code)
      if (!pairing) throw new Error('That pairing code doesn’t look right. Start again from the Devices page.')
      const state = await readJson(p.state)
      if (!state || !(await exists(p.launcher))) throw new Error('cma-agent isn’t set up on this computer yet.')
      const say = (text) => { log(text); progress(String(text).slice(0, 180)) }
      await pairWith(pairing, say)
      await startService(say)
    }).then(status)
  }

  // Remove everything setup put here. The coding CLIs' sign-ins
  // (~/.configure-my-ai/*-profiles, and the CLIs' own folders) stay.
  function uninstall () {
    return exclusive(async () => {
      if (!isSupported(platform)) throw new Error(unsupportedMessage(platform))
      await stopService()
      const state = await readJson(p.state)
      await fs.rm(p.npmPrefix, { recursive: true, force: true })
      if (!state || state.node?.source === 'bundled') await fs.rm(p.nodeDir, { recursive: true, force: true })
      await fs.rm(p.launcher, { force: true })
      await fs.rm(p.config, { force: true })
      await fs.rm(p.state, { force: true })
    }).then(status)
  }

  // One watcher at a time: a newer window replaces the older one's.
  let signInWatch = null
  function watchSignIn (who, onResult) {
    if (signInWatch) clearInterval(signInWatch)
    const started = now()
    const timer = setInterval(async () => {
      const text = await fs.readFile(p.signInResult, 'utf8').catch(() => null)
      const done = text !== null && /^\d+\s*$/.test(text)
      if (!done && now() - started < signInWaitMs) return
      clearInterval(timer)
      if (signInWatch === timer) signInWatch = null
      if (!done) return
      await fs.rm(p.signInResult, { force: true }).catch(() => {})
      try { onResult({ ...who, ok: Number(text) === 0 }) } catch {}
    }, signInPollMs)
    timer.unref?.()
    signInWatch = timer
  }

  // Open a terminal window on the coding CLI's own sign-in, for the login
  // named (`profile`, a slug) or the one unnamed work runs on. The window is
  // the user's from there: this resolves once it has opened. How it ended
  // arrives later through onResult({ runtime, profile, ok }), read from the
  // exit status the window's script leaves behind; a window closed without
  // finishing reports nothing.
  async function signIn ({ runtime, profile, onResult } = {}) {
    if (!isSupported(platform)) throw new Error(unsupportedMessage(platform))
    const id = normalizeRuntime(runtime)
    if (!id) throw new Error('That isn’t a coding CLI this app can sign in. Reload the Devices page and try again.')
    const slug = normalizeProfile(profile)
    if (slug === null) throw new Error('That isn’t a login on this computer. Reload the Devices page and try again.')
    if (busy) throw new Error('Setup is still running on this computer. Try again when it finishes.')
    if (!(await readJson(p.state)) || !(await exists(p.launcher))) throw new Error('cma-agent isn’t set up on this computer yet.')
    if (now() - lastSignIn < SIGN_IN_GAP_MS) throw new Error('The sign-in window is already opening.')
    lastSignIn = now()

    const manual = `${p.launcher} runtimes:login --runtime ${id}${slug ? ` --profile ${slug}` : ''}`
    await fs.rm(p.signInResult, { force: true })
    await fs.writeFile(p.signInScript, signInScript({ launcher: p.launcher, runtime: id, profile: slug, result: p.signInResult }), { mode: 0o755 })
    await fs.chmod(p.signInScript, 0o755)
    // Where each terminal app is, looked up first: on Linux the app runs
    // with whatever PATH the desktop session gave it.
    const found = new Map()
    if (platform === 'linux') {
      const dirs = [...new Set([...String(envPath).split(':'), '/usr/local/bin', ...SYSTEM_PATH.split(':')].filter((d) => d && path.isAbsolute(d)))]
      for (const [name] of LINUX_TERMINALS) {
        for (const dir of dirs) {
          if (!found.has(name) && (await exists(path.join(dir, name)))) found.set(name, path.join(dir, name))
        }
      }
    }
    const resolved = terminalCommand({ platform, script: p.signInScript, preferred: terminal, has: (name) => found.has(name) })
    if (!resolved) {
      throw new Error(`Couldn’t find a terminal app to open. Open one yourself and run: ${manual}`)
    }
    const file = found.get(resolved[0]) || resolved[0]
    await new Promise((resolve, reject) => {
      let child
      try {
        child = spawn(file, resolved[1], { detached: true, stdio: 'ignore', env: { ...process.env, PATH: [envPath, SYSTEM_PATH].filter(Boolean).join(':') } })
      } catch (error) {
        reject(error)
        return
      }
      child.once('error', reject)
      child.once('spawn', resolve)
      child.unref()
    }).catch(() => { throw new Error(`Couldn’t open a terminal window. Open one yourself and run: ${manual}`) })
    log(`sign-in window opened for ${id} (${path.basename(file)})`)
    if (typeof onResult === 'function') watchSignIn({ runtime: id, profile: slug || null }, onResult)
    return { opened: true, runtime: id, profile: slug || null }
  }

  // App launch: a companion with no login item (no systemd) is started here.
  async function ensureRunning () {
    const state = await readJson(p.state)
    if (!state || state.service !== 'detached' || busy) return false
    if (await detachedAlive()) return false
    await startDetached()
    return true
  }

  return { status, install, pair, uninstall, signIn, ensureRunning, paths: p }
}

module.exports = {
  createAgentInstaller,
  isSupported,
  unsupportedMessage,
  normalizeCode,
  normalizeRuntime,
  normalizeProfile,
  signInScript,
  terminalCommand,
  SIGN_IN_RUNTIMES,
  nodeMajor,
  nodeCandidates,
  nodeDistName,
  shasumFor,
  agentPath,
  launcherScript,
  launchdPlist,
  systemdUnit,
  paths,
  NODE_VERSION,
  AGENT_TARBALL,
  LAUNCHD_LABEL,
}
