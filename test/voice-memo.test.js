// A Manager reply as a voice memo (src/voice-memo-view.js,
// src/voice-memo-audio.js): what main keeps from the server's
// `voice_memo`, what a page may see, and the rules for fetching the audio.

const test = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const V = require('../src/voice-memo-view')
const { createAudioFetcher, audioType } = require('../src/voice-memo-audio')
const chat = require('../src/widget-chat')
const composer = require('../src/island-composer')
const { isAppUrl } = require('../src/url-policy')

const AUDIO = 'https://configuremyai.com/workspaces/1/ai_configurations/2/chats/3/messages/9/voice_memo'
const READY = { state: 'ready', transcript: 'The launch plan is ready.\n\nAda needs a review.', audio_url: AUDIO, content_type: 'audio/mpeg', reason: null }

test('main keeps the audio url only on our own host; ready without one reads as failed', () => {
  assert.deepEqual(V.validVoiceMemo(READY, { isAppUrl }), { state: 'ready', transcript: 'The launch plan is ready.\n\nAda needs a review.', reason: '', content_type: 'audio/mpeg', audio_url: AUDIO })
  for (const audio_url of ['https://evil.example/x.mp3', 'http://configuremyai.com/x', 'https://u:p@configuremyai.com/x', `${AUDIO}#t=3`, 'blob:https://configuremyai.com/x', null]) {
    const memo = V.validVoiceMemo({ ...READY, audio_url }, { isAppUrl })
    assert.equal(memo.state, 'failed', String(audio_url))
    assert.equal(memo.audio_url, null)
    assert.ok(memo.reason)
  }
  assert.equal(V.validVoiceMemo({ state: 'pending', transcript: '', audio_url: AUDIO }, { isAppUrl }).audio_url, null, 'only a ready memo keeps a url')
  assert.equal(V.validVoiceMemo({ state: 'failed', reason: 'Speech is off for this workspace.' }, { isAppUrl }).reason, 'Speech is off for this workspace.')
  assert.equal(V.validVoiceMemo({ state: 'playing' }, { isAppUrl }), null)
  assert.equal(V.validVoiceMemo({ ...READY, content_type: 'text/html' }, { isAppUrl }).content_type, 'audio/mpeg')
  assert.equal(V.timeLabel(65.9), '1:05')
  assert.deepEqual(V.SPEEDS, [1, 1.25, 1.5, 2])
})

test('the conversation keeps the url for main; a page, the island included, never sees it', () => {
  const c = chat.conversationFrom({ bot_id: 'manager', messages: [{ id: 9, role: 'assistant', body: 'The launch plan is ready.', voice_memo: READY }, { id: 10, role: 'user', body: 'x', voice_memo: READY }] }, 'manager')
  assert.equal(chat.voiceMemoUrlIn(c, '9'), AUDIO)
  assert.equal(chat.voiceMemoUrlIn(c, '10'), null, 'a person\'s message never carries one')
  assert.equal(c.messages[1].voice_memo, undefined)
  const page = chat.popoverConversation('manager', c, null)
  assert.deepEqual(page.messages[0].voice_memo, { state: 'ready', transcript: READY.transcript, reason: '' })
  const island = composer.composerView({ manager: null, conversation: c })
  assert.ok(!JSON.stringify(page).includes(AUDIO))
  assert.ok(!JSON.stringify(island).includes(AUDIO))
  assert.equal(island.history.find((m) => m.id === '9').voice_memo.state, 'ready')
  const pending = chat.conversationFrom({ bot_id: 'manager', messages: [{ id: 11, role: 'assistant', body: 'Here it is.', voice_memo: { state: 'pending', transcript: '' } }] }, 'manager')
  assert.equal(chat.voiceMemoUrlIn(pending, '11'), null)
  assert.ok(!('voice_memo' in chat.conversationFrom({ bot_id: 'manager', messages: [{ id: 12, role: 'assistant', body: 'x' }] }, 'manager').messages[0]), 'older server')
})

function fakeNet (respond) {
  const requests = []
  return {
    requests,
    net: {
      request (opts) {
        const req = new EventEmitter()
        req.headers = {}
        req.opts = opts
        req.setHeader = (k, v) => { req.headers[k] = v }
        req.abort = () => req.emit('abort')
        req.end = () => setImmediate(() => respond(req))
        requests.push(req)
        return req
      },
    },
  }
}
const respondWith = (status, type, chunks) => (req) => {
  const res = new EventEmitter()
  res.statusCode = status
  res.headers = { 'content-type': type }
  req.emit('response', res)
  for (const c of chunks) res.emit('data', Buffer.from(c))
  res.emit('end')
}

test('the audio: fetched on the signed-in session, our host only, audio only, size-capped, no redirects', async () => {
  const session = { defaultSession: { id: 'default' } }
  let f = fakeNet(respondWith(200, 'audio/mpeg; charset=binary', ['ID3', 'data']))
  const got = await createAudioFetcher({ net: f.net, session, isAppUrl })(AUDIO)
  assert.equal(got.type, 'audio/mpeg')
  assert.equal(Buffer.from(got.bytes).toString(), 'ID3data')
  assert.equal(f.requests[0].opts.useSessionCookies, true)
  assert.equal(f.requests[0].opts.session, session.defaultSession)
  assert.equal(f.requests[0].opts.redirect, 'manual')

  for (const url of ['https://evil.example/a.mp3', 'http://configuremyai.com/a', 'nope']) {
    f = fakeNet(respondWith(200, 'audio/mpeg', ['x']))
    assert.equal(await createAudioFetcher({ net: f.net, session, isAppUrl })(url), null)
    assert.equal(f.requests.length, 0, url)
  }
  f = fakeNet(respondWith(200, 'text/html', ['<html>sign in</html>']))
  assert.equal(await createAudioFetcher({ net: f.net, session, isAppUrl })(AUDIO), null, 'a sign-in page is not audio')
  f = fakeNet(respondWith(401, 'audio/mpeg', []))
  assert.equal(await createAudioFetcher({ net: f.net, session, isAppUrl })(AUDIO), null)
  f = fakeNet(respondWith(200, 'audio/mpeg', ['12345', '67890']))
  assert.equal(await createAudioFetcher({ net: f.net, session, isAppUrl, maxBytes: 8 })(AUDIO), null, 'over the cap')
  f = fakeNet((req) => req.emit('redirect', 302, 'GET', 'https://configuremyai.com/login'))
  assert.equal(await createAudioFetcher({ net: f.net, session, isAppUrl })(AUDIO), null)
  assert.equal(audioType(['audio/wav']), 'audio/wav')
  assert.equal(audioType('video/mp4'), null)
})
