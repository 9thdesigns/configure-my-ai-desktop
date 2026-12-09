const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { createAgentSetup, parseSetupLink, setupLinkIn, redactLink } = require('../src/agent-setup')

// "Set up this computer" started from the web: a configuremyai:// link, or a
// handoff the server holds for the signed-in account. Neither installs
// anything before the approval card says Allow.

const TOKEN = 'tok_3fJ9aQ2mZx7Lr0Bv-Yw8'
const LINK = `configuremyai://setup-computer?setup_token=${TOKEN}`

test('only an exact setup link yields a token', () => {
  assert.equal(parseSetupLink(LINK), TOKEN)
  assert.equal(parseSetupLink(`configuremyai://setup-computer/?setup_token=${TOKEN}`), TOKEN)
  for (const bad of [
    `https://setup-computer?setup_token=${TOKEN}`,
    `configuremyai://other?setup_token=${TOKEN}`,
    `configuremyai://setup-computer/x?setup_token=${TOKEN}`,
    `configuremyai://setup-computer:8080?setup_token=${TOKEN}`,
    `configuremyai://user@setup-computer?setup_token=${TOKEN}`,
    `configuremyai://setup-computer?setup_token=${TOKEN}&server=https://evil.test`,
    `configuremyai://setup-computer?setup_token=${TOKEN}#x`,
    'configuremyai://setup-computer?setup_token=short',
    'configuremyai://setup-computer?setup_token=has%20spaces%20in%20the%20token',
    'configuremyai://setup-computer',
    `configuremyai://setup-computer?setup_token=${'a'.repeat(2000)}`,
    '', null, 42,
  ]) assert.equal(parseSetupLink(bad), null, `refused: ${String(bad).slice(0, 80)}`)
})

test('the link is found among launch arguments, and never logged with its token', () => {
  assert.equal(setupLinkIn(['/opt/app/electron', '--flag', LINK]), LINK)
  assert.equal(setupLinkIn(['/opt/app/electron', '.']), null)
  assert.equal(setupLinkIn(null), null)
  assert.ok(!redactLink(LINK).includes(TOKEN))
  assert.ok(!redactLink(`configuremyai://x?${TOKEN}`).includes(TOKEN))
})

function harness ({ allow = true, responses = {}, platform = 'linux', installError = null } = {}) {
  const log = []
  const requests = []
  const events = []
  let clock = 1_000_000
  const setup = createAgentSetup({
    platform,
    card: { tool: 'install_agent' },
    now: () => clock,
    log: (line) => log.push(line),
    confirm: async (card) => { events.push(['card', card.tool]); return allow },
    request: async (req) => {
      requests.push(req)
      events.push(['request', req.method, req.path])
      return responses[req.path] || { status: 0 }
    },
    installer: {
      status: async () => ({ supported: true, busy: false }),
      install: async ({ code, progress }) => {
        events.push(['install', code])
        progress('Installing cma-agent…')
        if (installError) throw new Error(installError)
        return { installed: true, paired: true }
      },
    },
    onProgress: (text) => events.push(['progress', text]),
    onDone: () => events.push(['done']),
    onError: (message) => events.push(['error', message]),
  })
  return { setup, log, requests, events, tick: (ms) => { clock += ms } }
}

test('a setup link: the card first, then the token is redeemed, then the install', async () => {
  const h = harness({ responses: { '/desktop/agent_setup/redeem': { status: 201, json: { code: 'ABCD-2345' } } } })
  const result = await h.setup.handleLink(LINK)
  assert.equal(result.ok, true)
  assert.deepEqual(h.events, [
    ['card', 'install_agent'],
    ['request', 'POST', '/desktop/agent_setup/redeem'],
    ['install', 'ABCD-2345'],
    ['progress', 'Installing cma-agent…'],
    ['done'],
  ])
  assert.deepEqual(h.requests[0].body, { setup_token: TOKEN })
  assert.ok(!h.log.join('\n').includes(TOKEN), 'the token is not logged')
})

test('a setup link refused on the card spends nothing and installs nothing', async () => {
  const h = harness({ allow: false })
  assert.deepEqual(await h.setup.handleLink(LINK), { ok: false, cancelled: true })
  assert.deepEqual(h.events, [['card', 'install_agent']])
})

test('a link that is not a setup link asks nothing; a used one says so in words', async () => {
  const bad = harness()
  assert.deepEqual(await bad.setup.handleLink('configuremyai://setup-computer?setup_token=x&run=1'), { ok: false, ignored: true })
  assert.deepEqual(bad.events, [])

  const used = harness({ responses: { '/desktop/agent_setup/redeem': { status: 422, json: { error: 'used' } } } })
  const result = await used.setup.handleLink(LINK)
  assert.match(result.error, /expired or was already used/)
  assert.ok(!used.events.some(([name]) => name === 'install'))
  assert.deepEqual(used.events.at(-1)[0], 'error')
})

test('a web handoff: asked for at most once a minute, card, pairing code from the session, install', async () => {
  const pending = { status: 200, json: { csrf_token: 'c'.repeat(40), supported_platforms: ['darwin', 'linux'], handoff_pending: true, handoff_expires_at: '2026-12-09T04:00:00Z' } }
  const h = harness({ responses: { '/desktop/agent_setup.json': pending, '/devices/desktop-pairing': { status: 200, json: { code: 'WXYZ-6789' } } } })
  assert.equal((await h.setup.checkHandoff()).ok, true)
  assert.deepEqual(h.events.map((e) => e.slice(0, 3)), [
    ['request', 'GET', '/desktop/agent_setup.json'],
    ['card', 'install_agent'],
    ['request', 'POST', '/devices/desktop-pairing'],
    ['install', 'WXYZ-6789'],
    ['progress', 'Installing cma-agent…'],
    ['done'],
  ])
  assert.equal(h.requests[1].csrfToken, 'c'.repeat(40))
  // Focus again straight away: the server is not asked.
  assert.deepEqual(await h.setup.checkHandoff(), { ok: false, skipped: true })
  assert.equal(h.requests.length, 2)
})

test('a web handoff: nothing pending, signed out, or not this OS asks nothing', async () => {
  for (const [responses, platform] of [
    [{ '/desktop/agent_setup.json': { status: 200, json: { handoff_pending: false } } }, 'linux'],
    [{ '/desktop/agent_setup.json': { status: 401, json: { error: 'signed out' } } }, 'linux'],
    [{ '/desktop/agent_setup.json': { status: 200, json: { handoff_pending: true, supported_platforms: ['darwin', 'linux'] } } }, 'win32'],
    [{}, 'linux'],
  ]) {
    const h = harness({ responses, platform })
    assert.equal((await h.setup.checkHandoff()).ok, false)
    assert.ok(!h.events.some(([name]) => name === 'card' || name === 'install'))
  }
})

test('a handoff refused on the card, or one that failed, is not asked about again', async () => {
  const pending = { status: 200, json: { handoff_pending: true, handoff_expires_at: 'T1' } }
  const refused = harness({ allow: false, responses: { '/desktop/agent_setup.json': pending } })
  assert.equal((await refused.setup.checkHandoff()).cancelled, true)
  refused.tick(61_000)
  assert.equal((await refused.setup.checkHandoff()).refused, true)
  assert.equal(refused.events.filter(([name]) => name === 'card').length, 1)

  const failed = harness({ installError: 'cma-agent didn’t install', responses: { '/desktop/agent_setup.json': pending, '/devices/desktop-pairing': { status: 200, json: { code: 'WXYZ-6789' } } } })
  assert.match((await failed.setup.checkHandoff()).error, /didn’t install/)
  failed.tick(61_000)
  await failed.setup.checkHandoff()
  assert.equal(failed.events.filter(([name]) => name === 'card').length, 1)
})

test('the app registers the scheme the web links to, and packages it', () => {
  const main = fs.readFileSync(path.join(__dirname, '..', 'src', 'main.js'), 'utf8')
  assert.match(main, /requestSingleInstanceLock\(\)/)
  assert.match(main, /app\.on\('open-url'/)
  assert.match(main, /app\.on\('second-instance'/)
  const builder = fs.readFileSync(path.join(__dirname, '..', 'electron-builder.yml'), 'utf8')
  assert.match(builder, /protocols:\n\s+- name: Configure My AI\n\s+schemes: \[configuremyai\]/)
})
