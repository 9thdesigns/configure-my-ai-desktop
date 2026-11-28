'use strict'

// The island mirrors the dock (Dave, t541u): whichever avatars are active in
// the sidebar widget — a bot working, a bot with something unread or waiting
// on the user, or the bot whose chat is open in the widget — show on the
// island too, with the same working dots and counter (the jelly badge,
// CmaJellyBadge.forBot, from the same fields the dock paints its seats
// with). It reads the dock's own state (the widget store both windows
// share) and the widget's open chat, so it moves when the dock does; it never
// polls on its own.
//
// Several active: a compact stacked row, the most recently active first
// (it leads the pill), up to MAX_STACK faces and "+N" for the rest.
// Recency is kept by the island controller (trackRecency): a bot is stamped
// when it becomes active, or when its activity steps up (starts working,
// gets a reply, its count grows, it starts waiting, its chat opens).
//
// Pure: test/island-active.test.js.

const { dockBots } = require('./widget-state')
const { forBot } = require('./jelly-badge')

const MAX_STACK = 3

const paused = (bot) => bot?.state?.status === 'paused'
const count = (bot) => Math.min(Math.max(Math.trunc(Number(bot?.needs_count)) || 0, 0), 9999)

// What makes a dock bot active, or null when it is not: exactly what makes
// its dock seat show a badge or the working dots (CmaJellyBadge.forBot, the
// dock's own rule), or its chat being the one open in the widget.
function activity (bot, openBotId) {
  if (!bot) return null
  const open = bot.id === openBotId
  const { mode } = forBot({ paused: paused(bot), waiting: bot.state?.waiting || null, mood: bot.mood, needs_count: bot.needs_count })
  if (!mode && !open) return null
  return {
    open,
    working: mode === 'working',
    responded: mode === 'unread',
    waiting: mode === 'waiting' || mode === 'failed' ? (bot.state?.waiting || mode) : null,
    unread: mode ? count(bot) : 0,
  }
}

// A step up in a bot's activity: what re-stamps it as the most recent.
function signature (a) {
  return [a.working ? 'w' : '', a.responded ? 'r' : '', a.waiting || '', a.open ? 'o' : ''].join('|')
}
function steppedUp (before, now) {
  if (!before) return true
  if (now.unread > before.unread) return true
  if (now.working && !before.working) return true
  if (now.responded && !before.responded) return true
  if (now.waiting && now.waiting !== before.waiting) return true
  if (now.open && !before.open) return true
  return false
}

// The next recency map: { [botId]: { at, activity } } for the active bots,
// a bot stamped `now` when it becomes active or steps up; inactive bots
// dropped. `previous` is not changed.
// Stamps only ever go up, even within one millisecond: the later step up
// always leads.
let lastStamp = 0
function stamp () {
  lastStamp = Math.max(Date.now(), lastStamp + 1)
  return lastStamp
}

function trackRecency (previous, state, { openBotId = null, now = stamp() } = {}) {
  const next = {}
  for (const bot of dockBots(state)) {
    const a = activity(bot, openBotId)
    if (!a) continue
    const before = previous && previous[bot.id]
    const fresh = !before || steppedUp(before.activity, a)
    next[bot.id] = { at: fresh ? now : before.at, activity: a, sig: signature(a) }
  }
  return next
}

// The island's face for one dock bot: the dock's own fields, so the page
// paints the same badge (CmaJellyBadge.forBot) and the same avatar.
function faceOf (bot) {
  return {
    id: bot.id,
    name: bot.name,
    avatar_url: bot.avatar_url,
    avatar_color: bot.avatar_color,
    avatar_shape: bot.avatar_shape,
    ...(bot.avatar ? { avatar: bot.avatar } : {}),
    mood: bot.mood,
    waiting: bot.state?.waiting || null,
    needs_count: count(bot),
    paused: paused(bot),
  }
}

// The active dock bots, most recent first (ties keep the dock's order), as
// faces with `working`, `unread` and `open`.
function activeBots (state, { openBotId = null, recency = null } = {}) {
  const bots = dockBots(state)
  const order = new Map(bots.map((b, i) => [b.id, i]))
  return bots
    .map((bot) => ({ bot, a: activity(bot, openBotId) }))
    .filter(({ a }) => a)
    .sort((x, y) => ((recency?.[y.bot.id]?.at ?? 0) - (recency?.[x.bot.id]?.at ?? 0)) || (order.get(x.bot.id) - order.get(y.bot.id)))
    .map(({ bot, a }) => ({ ...faceOf(bot), working: a.working, unread: a.unread, open: a.open }))
}

// What the island sends for the row: the first MAX_STACK faces and how many more.
function activeStack (state, options) {
  const all = activeBots(state, options)
  return { faces: all.slice(0, MAX_STACK), more: Math.max(0, all.length - MAX_STACK), total: all.length }
}

module.exports = { MAX_STACK, activity, trackRecency, activeBots, activeStack }
