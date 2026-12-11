// Quick chat's thread shape, shared rules with the web app's chat (its shared
// bubble component): which messages group, where a time separator goes and
// what it says, and the "Delivered" line under the latest outgoing message.
// Pure, and loaded both by the widget page (window.ChatFormat, before
// widget-view.js) and by node (test/chat-format.test.js).
//
//   * A time separator goes before the first message, and before any message
//     more than 15 minutes after the one before it. Local time:
//     "Today 7:53 PM", "Yesterday 3:10 PM", "Tuesday 9:04 AM" within the
//     last week, else "Nov 20, 4:15 PM" ("Nov 20, 2025, 4:15 PM" in another
//     year).
//   * Consecutive messages from the same role group (tight spacing, inner
//     corners squared off); a role change or a separator ends the group.
//   * "Delivered" sits under the latest user message once the server has it
//     (an id and a created_at), until the bot replies after it. Messages
//     still in the outbox show "Sending…" or "Not delivered" instead.
//   * While work runs for the conversation, one line says so at the end:
//     "Working on <title>" for one thing, "Working on N things" for more
//     (the web app's strip above its composer says the same).
//   * The iOS typing bubble (labelled "Replying", no visible word) follows a
//     message the server is answering beside that work, until the next
//     assistant message arrives; the working line sits under it.
//   * While the typing bubble shows, the working row sits directly above it
//     (Grok Bot's): the bot's face, ONE line saying what it is doing now
//     (the current step only; "Thinking" until a real step exists) and the
//     model as a caption. The server may say how the turn is going
//     (`working`: its live line, its steps in order, each done or active,
//     and the model it runs on); the line is its step in progress (or the
//     live line, or its latest step). Without it the line is "Thinking".

(function (root, factory) {
  const api = factory()
  if (typeof module === 'object' && module.exports) module.exports = api
  else root.ChatFormat = api
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict'

  const GAP_MS = 15 * 60 * 1000
  const DAY_MS = 24 * 60 * 60 * 1000
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
  const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
  // The turn in flight, as shown: its newest MAX_STEPS steps, labels and
  // the model cut short (widget-chat.js caps the same in main).
  const MAX_STEPS = 8
  const MAX_STEP_LABEL = 120
  const MAX_MODEL = 60
  // The working row's one line: the current step, at most 60 characters.
  const MAX_LINE = 60
  const STEP_STATES = ['done', 'active', 'pending']

  const time = (value) => {
    const t = typeof value === 'string' ? Date.parse(value) : NaN
    return Number.isFinite(t) ? t : null
  }

  function clock (d) {
    const h = d.getHours()
    const m = d.getMinutes()
    return `${h % 12 || 12}:${m < 10 ? '0' : ''}${m} ${h < 12 ? 'AM' : 'PM'}`
  }

  const startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()

  // The separator's label for a message at `t` (ms), seen at `now` (ms).
  function timeLabel (t, now = Date.now()) {
    const d = new Date(t)
    const n = new Date(now)
    // Calendar days apart, by local midnights (a DST day is 23 or 25 hours).
    const days = Math.round((startOfDay(n) - startOfDay(d)) / DAY_MS)
    if (days === 0) return `Today ${clock(d)}`
    if (days === 1) return `Yesterday ${clock(d)}`
    if (days > 1 && days < 7) return `${WEEKDAYS[d.getDay()]} ${clock(d)}`
    const date = `${MONTHS[d.getMonth()]} ${d.getDate()}`
    return d.getFullYear() === n.getFullYear() ? `${date}, ${clock(d)}` : `${date}, ${d.getFullYear()}, ${clock(d)}`
  }

  // The rows to show, in order, each with a stable key:
  //   { key: 'sep:<id>', kind: 'separator', text }
  //   { key: '<id>', kind: 'message', role, body, groupStart, groupEnd, local?, screenshot?, attachments?, actions? }
  //   { key: 'status', kind: 'status', state: 'delivered' | 'sending' | 'failed', text }
  //   { key: 'steps', kind: 'steps', line, steps: [{ label, state }], model }
  //   { key: 'typing', kind: 'typing', label: 'Replying' | 'Typing' }
  //   { key: 'working', kind: 'status', state: 'working', text }
  // messages: the server's, oldest first. outbox: the user's messages not yet
  // confirmed, [{ key, body, failed }]. runningWork: [{ id, title }].
  // replyingAfter: the id of the user's message a send answered "responded"
  // left last. typing: the bot is working on an answer (its mood).
  // working: the server's turn in flight ({ steps, model }), or none.
  // A reply on its way, or a bot at work on one, is the working row (the
  // face and what it is doing now) with the typing bubble under it; the
  // bubble's generic word is only its label (aria), never shown. "Working
  // on …" says something, so it stays, as a caption under the bubble.
  function threadItems (messages, options = {}) {
    const items = deliveryItems(messages, options)
    const replying = awaitingReply(messages, options.replyingAfter)
    const working = workingView(options.working)
    if (replying || options.typing || working) {
      items.push({ key: 'steps', kind: 'steps', line: workingLine(working), ...(working || { steps: [], model: null }) })
      items.push({ key: 'typing', kind: 'typing', label: replying ? 'Replying' : 'Typing' })
    }
    const line = workingLabel(options.runningWork)
    if (line) items.push({ key: 'working', kind: 'status', state: 'working', text: line })
    return items
  }

  // Text, one line, cut to max ("…"), or ''.
  function cut (value, max) {
    if (typeof value !== 'string') return ''
    // eslint-disable-next-line no-control-regex
    const text = value.replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim()
    return text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`
  }

  // The turn in flight as the renderers show it: { steps: [{ label, state }],
  // model } with every value plain text, capped; null when there is nothing
  // to show. An unknown state is a step done. The live line (`label`) ends
  // the list as the step in progress when no step is (a bot's "Thinking"
  // with no steps; a provider phase after steps all done).
  function workingView (working) {
    if (!working || typeof working !== 'object' || Array.isArray(working)) return null
    const steps = (Array.isArray(working.steps) ? working.steps : [])
      .map((step) => {
        const label = step && typeof step === 'object' ? cut(step.label, MAX_STEP_LABEL) : ''
        return label ? { label, state: STEP_STATES.includes(step.state) ? step.state : 'done' } : null
      })
      .filter(Boolean)
    const live = cut(working.label, MAX_STEP_LABEL)
    if (live && !steps.some((step) => step.state === 'active')) steps.push({ label: live, state: 'active' })
    const model = cut(working.model, MAX_MODEL)
    return steps.length || model ? { steps: steps.slice(-MAX_STEPS), model: model || null } : null
  }

  // The working row's one line: the step in progress (the newest one, if
  // several), else the latest step, else "Thinking"; cut to MAX_LINE.
  function workingLine (view) {
    const steps = view && Array.isArray(view.steps) ? view.steps : []
    const active = steps.filter((step) => step.state === 'active').at(-1)
    const step = active || steps.filter((s) => s.state !== 'pending').at(-1) || steps.at(-1)
    return cut(step ? step.label : '', MAX_LINE) || 'Thinking'
  }

  // A bubble's shape by its text: 'emoji' for one to three emoji alone (no
  // bubble), 'short' for one or two characters (a round bubble), else null.
  const EMOJI_ONLY = /^(?:\p{Extended_Pictographic}|\p{Emoji_Modifier}|\p{Regional_Indicator}|\u200d|\ufe0f|\u20e3)+$/u
  function bubbleShape (body) {
    const text = typeof body === 'string' ? body.trim() : ''
    if (!text) return null
    const chars = [...text]
    if (chars.length <= 12 && EMOJI_ONLY.test(text) && chars.filter((c) => /\p{Extended_Pictographic}|\p{Regional_Indicator}/u.test(c)).length <= 3) return 'emoji'
    return chars.length <= 2 ? 'short' : null
  }

  // What a step's state says, for its aria label.
  const STEP_WORDS = { done: 'done', active: 'in progress', pending: 'not started' }
  const stepLabel = (step) => `${step.label}, ${STEP_WORDS[step.state] || STEP_WORDS.pending}`

  // The steps and the model caption as nodes, made with the page's own
  // el(tag, className, text) (text set as textContent, never HTML): an
  // ordered list, one item per step (a dot, then the label), and the model.
  function stepNodes (view, el) {
    const nodes = []
    if (view.steps.length) {
      const list = el('ol', 'working-step-list')
      list.setAttribute('aria-label', 'Steps')
      for (const step of view.steps) {
        const li = el('li', `working-step is-${step.state}`)
        li.setAttribute('aria-label', stepLabel(step))
        if (step.state === 'active') li.setAttribute('aria-current', 'step')
        const dot = el('span', 'working-step-dot')
        dot.setAttribute('aria-hidden', 'true')
        li.append(dot, el('span', 'working-step-label', step.label))
        list.append(li)
      }
      nodes.push(list)
    }
    if (view.model) {
      const caption = el('p', 'working-model', view.model)
      caption.setAttribute('role', 'note')
      caption.setAttribute('aria-label', `Model: ${view.model}`)
      nodes.push(caption)
    }
    return nodes
  }

  function workingLabel (runningWork) {
    const work = Array.isArray(runningWork) ? runningWork : []
    if (!work.length) return ''
    return work.length === 1 && work[0] && work[0].title ? `Working on ${work[0].title}` : `Working on ${work.length} ${work.length === 1 ? 'thing' : 'things'}`
  }

  // No assistant message has come after the one the reply was promised for.
  function awaitingReply (messages, after) {
    const at = after ? messages.findIndex((m) => m.id === after) : -1
    return at >= 0 && !messages.slice(at + 1).some((m) => m.role === 'assistant')
  }

  function deliveryItems (messages, { outbox = [], now = Date.now() }) {
    const items = []
    let prevTime = null
    let prev = null // the last message item
    let first = true
    const push = (item, t) => {
      const gap = t !== null && (first || (prevTime !== null && t - prevTime > GAP_MS))
      if (gap) items.push({ key: `sep:${item.key}`, kind: 'separator', text: timeLabel(t, now) })
      const startsGroup = !prev || prev.role !== item.role || gap
      item.groupStart = startsGroup
      item.groupEnd = true
      if (prev && !startsGroup) prev.groupEnd = false
      items.push(item)
      prev = item
      first = false
      if (t !== null) prevTime = t
    }
    // Attachments ride along (thumbnails and file cards under the words).
    const files = (m) => (Array.isArray(m.attachments) && m.attachments.length ? { attachments: m.attachments } : {})
    // So do a reply's action cards (chat-actions.js).
    const cards = (m) => (m.role === 'assistant' && Array.isArray(m.actions) && m.actions.length ? { actions: m.actions } : {})
    // And a reply's voice memo (voice-memo-view.js).
    const memo = (m) => (m.role === 'assistant' && m.voice_memo ? { voice_memo: m.voice_memo } : {})
    // And its notice (the recovery card, provider-notice.js).
    const note = (m) => (m.role === 'assistant' && m.notice ? { notice: m.notice } : {})
    for (const m of messages) push({ key: m.id, kind: 'message', role: m.role, body: m.body, ...(m.screenshot ? { screenshot: true } : {}), ...files(m), ...cards(m), ...memo(m), ...note(m) }, time(m.created_at))
    for (const o of outbox) push({ key: o.key, kind: 'message', role: 'user', body: o.body, local: o.failed ? 'failed' : 'sending', ...(o.screenshot ? { screenshot: true } : {}), ...files(o) }, null)

    // The status line: under the last outbox message, else under the latest
    // confirmed user message the bot hasn't answered yet.
    const lastOut = outbox[outbox.length - 1]
    if (lastOut) {
      items.push(lastOut.failed
        ? { key: 'status', kind: 'status', state: 'failed', text: 'Not delivered' }
        : { key: 'status', kind: 'status', state: 'sending', text: 'Sending…' })
      return items
    }
    for (let i = items.length - 1; i >= 0; i--) {
      const item = items[i]
      if (item.kind !== 'message') continue
      if (item.role === 'assistant') break
      if (item.role !== 'user') continue
      const m = messages.find((x) => x.id === item.key)
      if (m && time(m.created_at) !== null) items.splice(i + 1, 0, { key: 'status', kind: 'status', state: 'delivered', text: 'Delivered' })
      break
    }
    return items
  }

  // Seconds since the turn began, as the working row shows it once 10s
  // have gone: "12s", "1m 05s"; '' before then.
  const ELAPSED_AFTER_MS = 10 * 1000
  function elapsedLabel (ms) {
    if (!Number.isFinite(ms) || ms < ELAPSED_AFTER_MS) return ''
    const s = Math.floor(ms / 1000)
    return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`
  }

  return { GAP_MS, MAX_STEPS, MAX_STEP_LABEL, MAX_MODEL, MAX_LINE, ELAPSED_AFTER_MS, timeLabel, threadItems, awaitingReply, workingView, workingLine, elapsedLabel, bubbleShape, stepLabel, stepNodes }
})
