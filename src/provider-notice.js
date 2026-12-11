'use strict'

// The recovery card under a reply that another provider answered (batch
// 2108, C1/C4 in the Rails app's docs/specs/batch-2108-spec.md): the
// server's `notice` of kind provider_failure on a message, validated here
// for main, and the actions it offers, run by main.
//
//   notice: { kind: 'provider_failure', code, text, note, compact, resolved,
//             failed: { credential_id, name, provider, device_id, machine },
//             answered_on: { credential_id, name, model } | null,
//             actions: [{ id, label, primary, credential_id?, href? }],
//             // login_expired on a local machine also carries the old
//             // runtime_login_expired fields, which the shell's own
//             // sign-in uses:
//             device_id, runtime, profile }
//
// A page sees the words and the buttons' ids and labels only; it sends back
// the message id and an action id, and main does the rest with what it
// validated here: hrefs are main's (our own pages in the app window; a
// provider's billing page in the browser), the credential is main's, the
// sign-in is the shell's own (runtime-sign-in.js) or the server's.
//
// Never a terminal command in what is shown: a sentence naming one is
// dropped (the server scrubs them too; this is the second lock).

const { APP_URL, isAppUrl } = require('./url-policy')

const KIND = 'provider_failure'
const CODES = Object.freeze(['login_expired', 'key_invalid', 'key_missing', 'rate_limited', 'outage', 'out_of_funds', 'machine_asleep', 'model_unavailable'])
const ACTIONS = Object.freeze(['sign_in', 'fix_key', 'fix_funds', 'wake', 'switch', 'use_cma', 'retry', 'manage', 'switch_back'])
// The ones that open a page rather than ask the server.
const OPENS = Object.freeze(['fix_key', 'fix_funds', 'manage'])
const MAX_BUTTONS = 3
const ID = /^[A-Za-z0-9_-]{1,64}$/
const COMMAND = /runtimes:login|cma-agent|(^|[\s"'`(])\/login\b/i

const validId = (v) => (typeof v === 'string' && ID.test(v) ? v : typeof v === 'number' && Number.isSafeInteger(v) && v > 0 ? String(v) : null)
function clean (value, max) {
  if (typeof value !== 'string') return ''
  // eslint-disable-next-line no-control-regex
  const s = value.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim()
  return s.length <= max ? s : `${s.slice(0, max - 1)}…`
}
// Words for the card, any sentence that names a terminal command removed.
function words (value, max) {
  const s = clean(value, max * 2)
  if (!COMMAND.test(s)) return clean(s, max)
  const kept = s.split(/(?<=[.!?])\s+/).filter((sentence) => !COMMAND.test(sentence)).join(' ')
  return clean(kept, max)
}

// An href main may open: our own pages (a path, or our absolute url) in the
// app window, or, for fix_funds only, a provider's https page in the
// browser. Else null.
function validHref (value, actionId) {
  if (typeof value !== 'string' || !value || value.length > 2048) return null
  let url
  try { url = new URL(value, APP_URL) } catch { return null }
  if (url.username || url.password) return null
  if (isAppUrl(url.toString()) && url.protocol === 'https:') return { url: url.toString(), app: true }
  if (actionId === 'fix_funds' && url.protocol === 'https:' && /^https:\/\//i.test(value)) return { url: url.toString(), app: false }
  return null
}

function validActions (list) {
  if (!Array.isArray(list)) return []
  const out = []
  const seen = new Set()
  for (const a of list.slice(0, 12)) {
    if (!a || typeof a !== 'object' || !ACTIONS.includes(a.id) || seen.has(a.id)) continue
    const label = clean(a.label, 40)
    if (!label) continue
    const href = OPENS.includes(a.id) ? validHref(a.href, a.id) : null
    // A page to open with no page we may open is no button.
    if (OPENS.includes(a.id) && !href && a.id !== 'manage') continue
    seen.add(a.id)
    out.push({
      id: a.id,
      label,
      primary: a.primary === true,
      credential_id: validId(a.credential_id),
      href: href || (a.id === 'manage' ? { url: `${APP_URL}/credentials`, app: true } : null),
    })
  }
  // The primary first, the rest in the server's order.
  return [...out.filter((a) => a.primary), ...out.filter((a) => !a.primary)]
}

// A recovery notice is told by its `code` and `actions` (web C1): kind
// provider_failure, or — for a machine's expired login — the older kind
// runtime_login_expired, which keeps its legacy fields beside the new ones
// so shipped builds still draw their one line.
const isRecovery = (input) => Boolean(input && typeof input === 'object' && (input.kind === KIND || input.kind === 'runtime_login_expired') && CODES.includes(input.code) && Array.isArray(input.actions))

function validProviderNotice (input) {
  if (!isRecovery(input)) return null
  const code = CODES.includes(input.code) ? input.code : null
  const text = words(input.text, 300)
  if (!code || !text) return null
  const failed = input.failed && typeof input.failed === 'object' ? input.failed : {}
  const answered = input.answered_on && typeof input.answered_on === 'object' ? input.answered_on : null
  return {
    kind: KIND,
    code,
    text,
    note: words(input.note, 200) || null,
    compact: input.compact === true,
    resolved: input.resolved === true,
    failed: {
      credential_id: validId(failed.credential_id),
      name: clean(failed.name, 80) || null,
      device_id: validId(failed.device_id),
      machine: clean(failed.machine, 80) || null,
    },
    answered_on: answered ? { name: clean(answered.name, 80) || null, model: clean(answered.model, 60) || null } : null,
    actions: validActions(input.actions),
    // The shell's own sign-in reads these (runtime-sign-in.js), as it does
    // for the older one-line notice.
    device_id: validId(input.device_id) || validId(failed.device_id),
    runtime: clean(input.runtime, 40) || null,
    profile: clean(input.profile, 80) || null,
  }
}

// What a page may see: the words, and each button's id, label and whether
// it is the primary one. A compact card (a repeat) is the server's one line
// ("Still signed out of Claude. Configure My AI answered.") and its primary
// button only.
function rendererProviderNotice (messageId, notice) {
  const actions = notice.compact ? notice.actions.filter((a) => a.primary).slice(0, 1) : notice.actions.slice(0, MAX_BUTTONS)
  return {
    id: messageId,
    kind: KIND,
    code: notice.code,
    text: notice.text,
    note: notice.compact ? null : notice.note,
    compact: notice.compact,
    actions: actions.map((a) => ({ id: a.id, label: a.label, primary: a.primary })),
  }
}

// The server's words for a refusal, or a plain one.
const refusal = (res) => clean(res && res.json && typeof res.json === 'object' ? res.json.error : '', 200) || 'That didn’t work. Try again.'

// Run one of a notice's actions. → { ok, error?, conversation?, opened? }
//   runtimeSignIn(notice) — the shell's own sign-in (runtime-sign-in.js)
//   providerAction(messageId, body) — POST to the server → { status, json }
//   openInApp(url), openLink(url)
function createNoticeActions ({ runtimeSignIn = async () => null, providerAction, openInApp = () => {}, openLink = () => {}, conversationFrom = () => null }) {
  const running = new Set()
  return async function perform ({ botId, messageId, notice, actionId }) {
    if (!notice || !messageId) return { ok: false, error: 'That isn’t there any more.' }
    // The older one-line notice: its one button is the sign-in.
    if (notice.kind !== KIND) {
      const outcome = await Promise.resolve(runtimeSignIn(notice)).catch(() => null)
      return outcome ? { ok: true, opened: Boolean(outcome.opened) } : { ok: false, error: 'Couldn’t start the sign-in. Try again.' }
    }
    const action = notice.actions.find((a) => a.id === actionId)
    if (!action) return { ok: false, error: 'That isn’t offered any more.' }
    const key = `${messageId}:${actionId}`
    if (running.has(key)) return { ok: false, busy: true }
    running.add(key)
    try {
      if (action.href) {
        if (action.href.app) openInApp(action.href.url)
        else openLink(action.href.url)
        return { ok: true, opened: true }
      }
      // A machine's expired login: this computer's own terminal sign-in, or
      // the server starts it on the other machine (runtime-sign-in.js).
      if (actionId === 'sign_in' && notice.device_id) {
        const outcome = await Promise.resolve(runtimeSignIn(notice)).catch(() => null)
        if (outcome) return { ok: true, opened: Boolean(outcome.opened) }
      }
      const body = { id: actionId, ...(action.credential_id ? { credential_id: action.credential_id } : {}) }
      const res = await Promise.resolve(providerAction(messageId, body)).catch(() => null)
      if (!res || !res.status) return { ok: false, error: 'Couldn’t reach Configure My AI. Try again.' }
      if (res.status < 200 || res.status >= 300) return { ok: false, error: refusal(res) }
      const json = res.json && typeof res.json === 'object' ? res.json : {}
      // A page to open (a sign-in started on the server): ours only.
      if (typeof json.open_url === 'string') {
        const href = validHref(json.open_url, 'sign_in')
        if (href && href.app) openInApp(href.url)
      }
      // C2 answers { notice, conversation: { credential_id, name }, open_url? }:
      // `conversation` there is the thread's provider, not its messages, so
      // the caller refetches the conversation (which carries the updated
      // notice). Only a whole conversation at the top level is taken as one.
      const conversation = json.bot_id ? conversationFrom(json, botId) : null
      return { ok: true, ...(conversation ? { conversation } : {}) }
    } finally {
      running.delete(key)
    }
  }
}

const providerActionsPath = (messageId) => {
  const id = validId(messageId)
  return id ? `/desktop/widget/messages/${encodeURIComponent(id)}/provider_actions` : null
}

module.exports = { KIND, CODES, ACTIONS, MAX_BUTTONS, isRecovery, validProviderNotice, rendererProviderNotice, createNoticeActions, providerActionsPath, validHref, words }
