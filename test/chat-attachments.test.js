// Attachments in the island and quick chat: the limits (src/chat-attachments.js),
// files staged in main (src/staged-files.js), the multipart upload and what a
// conversation's attachments keep (src/widget-chat.js).

const test = require('node:test')
const assert = require('node:assert/strict')
const C = require('../src/chat-attachments')
const { createStagedFiles } = require('../src/staged-files')
const { composeFrom, multipartBody, conversationFrom } = require('../src/widget-chat')

test('limits: 5 files per message and 20 MB each, unless the server says otherwise', () => {
  assert.deepEqual(C.limitsFrom(null), { maxFiles: 5, maxFileBytes: 20 * 1024 * 1024 })
  assert.deepEqual(C.limitsFrom({ max_files: 3, max_file_bytes: 1024 }), { maxFiles: 3, maxFileBytes: 1024 })
  const { accepted, refusals } = C.admit(4, [{ name: 'a.png', size: 10 }, { name: 'b.png', size: 10 }, { name: '/Users/x/big.mov', size: 21 * 1024 * 1024 }, { name: 'empty.txt', size: 0 }])
  assert.deepEqual(accepted.map((f) => f.name), ['a.png'])
  assert.deepEqual(refusals.map((r) => r.reason), ['b.png wasn’t added: 5 files per message.', 'big.mov is over the 20 MB limit.', 'empty.txt is empty.'])
})

test('staged files: names, sizes and thumbnails for the page; bytes only for the upload', () => {
  const staged = createStagedFiles({ thumbnail: () => 'data:image/png;base64,AAAA' })
  staged.add('manager', [
    { name: '/Users/dave/Desktop/shot.png', type: 'image/png', data: new Uint8Array([1, 2, 3]) },
    { name: 'notes.pdf', type: '', data: new Uint8Array([4]) },
  ])
  const view = staged.view('manager')
  assert.deepEqual(view.files.map((f) => [f.name, f.size, f.mime, f.preview]), [['shot.png', 3, 'image/png', 'data:image/png;base64,AAAA'], ['notes.pdf', 1, 'application/pdf', null]])
  assert.equal(JSON.stringify(view).includes('/Users'), false, 'never a path')
  staged.remove('manager', view.files[0].id)
  assert.deepEqual(staged.uploads('manager').map((f) => [f.name, [...f.bytes]]), [['notes.pdf', [4]]])
  assert.deepEqual(staged.view('other').files, [], 'per chat')
})

test('a send with files is multipart files[]: the body is only what was typed', () => {
  const command = composeFrom({ bot_id: 'manager', body: '' }, { files: [{ name: 'a/b/report.pdf', mime: 'application/pdf', bytes: Buffer.from('%PDF') }], requestId: 'req-12345678' })
  assert.equal(command.body.body, '')
  assert.deepEqual(command.files.map((f) => f.name), ['report.pdf'])
  const { body, contentType } = multipartBody(command.body, command.files, 'BOUND')
  assert.equal(contentType, 'multipart/form-data; boundary=BOUND')
  const text = body.toString('latin1')
  assert.match(text, /name="body"\r\n\r\n\r\n/)
  assert.match(text, /name="files\[\]"; filename="report\.pdf"\r\nContent-Type: application\/pdf\r\n\r\n%PDF\r\n--BOUND--\r\n$/)
  assert.doesNotMatch(text, /Attached file/)
  assert.equal(composeFrom({ bot_id: 'manager', body: '' }, {}), null, 'nothing to send')
})

test('a conversation keeps every file: kind, name, size, and a url on our origin only', () => {
  const conv = conversationFrom({
    bot_id: 'manager',
    messages: [{
      id: 'u1', role: 'user', body: '',
      attachments: [
        { kind: 'image', content_type: 'image/png', name: 'chart.png', size: 2048, url: 'https://configuremyai.com/desktop/attachments/x/chart.png' },
        { kind: 'file', content_type: 'application/pdf', name: '../../report.pdf', size: 9, url: 'https://evil.example/r.pdf' },
        { kind: 'image', content_type: 'image/svg+xml', name: 'logo.svg', size: 9, url: 'https://configuremyai.com/desktop/attachments/y/logo.svg' },
      ],
    }],
  }, 'manager')
  const [m] = conv.messages
  assert.equal(m.body, '', 'files alone are their cards, no made-up words')
  assert.deepEqual(m.attachments.map((a) => [a.kind, a.name, a.size, Boolean(a.url)]), [['image', 'chart.png', 2048, true], ['file', 'report.pdf', 9, false], ['file', 'logo.svg', 9, true]])
})
