import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createPromoFeed } from '../runtime/promo-feed.mjs'

const env = {
  WEB_PROMO_READER: 'reader@example.iam.gserviceaccount.com',
  WEB_PROMO_FOLDER_ID: 'uploads',
  WEB_PROMO_SHEET_ID: 'responses',
}
const header = [
  '타임스탬프',
  ' 제목 ',
  '내용',
  '이미지',
  '유튜브 링크',
  '버튼 이름',
  '버튼 링크',
  '게시 중단',
]
const watch = 'https://www.youtube.com/watch?v=abcdefghij1&t=5'
const clip = [45678, 'Title', 'Body', '', watch, '', 'https://example.org', false]
const upload = 'https://drive.google.com/open?id=privateFileId'
const photo = [45679, 'Poster', '', upload]
const png = Buffer.from('89504e470d0a1a0a', 'hex')

function fixture(...rows) {
  const calls = []
  let time = 0
  const data = {
    values: [header, ...rows],
    bytes: png,
    meta: { parents: ['uploads'], mimeType: 'image/png', size: '8', version: '1' },
  }
  async function fetchImpl(url, options) {
    calls.push({ url, ...options })
    const { hostname, search } = new URL(url)
    if (hostname === 'metadata.google.internal') return Response.json({ access_token: 'source' })
    if (hostname === 'iamcredentials.googleapis.com') {
      return Response.json({ accessToken: 'delegate', expireTime: new Date(3600000).toISOString() })
    }
    if (hostname === 'sheets.googleapis.com') return Response.json({ values: data.values })
    if (hostname !== 'www.googleapis.com') throw new Error('Unexpected destination')
    if (data.offline) throw new Error('Sensitive file privateFileId')
    if (data.status && (!data.mediaOnly || search === '?alt=media')) {
      return new Response('privateFileId', { status: data.status })
    }
    if (search === '?alt=media') return new Response(data.bytes)
    return Response.json(data.meta)
  }
  const { current } = createPromoFeed({ env, fetchImpl, now: () => time })
  return {
    current,
    calls,
    data,
    advance: (ms = 30000) => {
      time += ms
    },
  }
}

test('missing or unsafe configuration never requests credentials', async () => {
  let calls = 0
  for (const config of [{}, { ...env, WEB_PROMO_SHEET_ID: '../other' }]) {
    const feed = createPromoFeed({ env: config, fetchImpl: () => calls++ })
    assert.equal(await feed.current(), null)
  }
  assert.equal(calls, 0)
})

test('one read-only delegated request per refresh, fixed tab and raw checkbox values', async () => {
  const { current, calls, data, advance } = fixture(clip)
  const [a, b] = await Promise.all([current(), current()])
  assert.equal(a, b)
  assert.match(a.item.id, /^promo-[0-9a-f]{64}$/)
  assert.equal(a.item.youtubeUrl, watch)
  assert.equal(a.item.buttonLabel, '자세히 보기')
  assert.equal(calls.length, 3)
  const [source, iam, sheet] = calls
  assert.equal(source.headers['Metadata-Flavor'], 'Google')
  assert.ok(iam.url.endsWith(`/${env.WEB_PROMO_READER}:generateAccessToken`))
  assert.equal(iam.headers.Authorization, 'Bearer source')
  assert.deepEqual(JSON.parse(iam.body).scope, [
    'https://www.googleapis.com/auth/drive.readonly',
    'https://www.googleapis.com/auth/spreadsheets.readonly',
  ])
  assert.equal(sheet.headers.Authorization, 'Bearer delegate')
  assert.ok(
    decodeURIComponent(sheet.url).endsWith(
      "/values/'설문지 응답 시트1'!A:H?valueRenderOption=UNFORMATTED_VALUE",
    ),
  )
  assert.ok(calls.every((c) => c.signal instanceof AbortSignal && c.redirect === 'error'))
  const shorts = 'https://youtube.com/shorts/abcdefghij2?si=abc'
  data.values.push([45679, 'Next', '', '', shorts])
  advance(29999)
  assert.equal(await current(), a)
  advance(1)
  const next = await current()
  assert.equal(next.item.youtubeUrl, shorts)
  assert.notEqual(next.item.id, a.item.id)
  assert.equal(calls.length, 4)
  data.values[0] = header.slice(0, 7)
  advance()
  assert.equal(await current(), null)
})

test('bad submissions cannot trigger arbitrary requests or revive a stopped post', async () => {
  const { current, calls, data, advance } = fixture(
    [...clip],
    [45679, 'Neither'],
    [45680, 'Both', '', upload, watch],
    [45681, 'Multiple', '', `${upload}, ${upload}`],
    [45682, 'Foreign', '', 'https://example.org/file/d/privateFileId/view'],
    [45683, 'Spoofed', '', '', watch.replace('.com', '.com.example.org')],
    [45684, 'Button', '', '', watch, 'Open', 'https://user@example.com'],
    [45685, 'Button', '', '', watch, 'Open', 'javascript:alert(1)'],
    [45686, 'Button', '', '', watch, 'Open'],
  )
  assert.equal((await current()).item.title, 'Title')
  assert.equal(calls.length, 3)
  data.values.splice(2, 0, [...clip.slice(0, 7), true])
  advance()
  assert.equal(await current(), null)
  data.values.push(photo)
  advance()
  assert.equal((await current()).item.title, 'Poster')
})

test('only public fields escape; recheck membership without downloading unchanged bytes', async () => {
  const { current, calls, data, advance } = fixture(photo)
  const result = await current()
  assert.deepEqual(result.picture, { type: 'image/png', bytes: png })
  assert.equal(result.item.imageUrl, '/__web/promo-media/' + result.item.id)
  assert.doesNotMatch(JSON.stringify(result), /privateFileId|uploads|delegate/)
  advance()
  assert.deepEqual(await current(), result)
  data.meta.parents = ['other']
  advance()
  assert.equal(await current(), null)
  assert.equal(calls.filter((c) => c.url.endsWith('?alt=media')).length, 1)
})

test('reject oversized, mismatched, trashed and disguised images before publication', async () => {
  const { current, calls, data, advance } = fixture(clip, photo)
  for (const changes of [{ size: 10485761 }, { trashed: true }, { mimeType: 'image/svg+xml' }]) {
    const original = data.meta
    data.meta = { ...original, ...changes }
    assert.equal((await current()).item.title, 'Title')
    data.meta = original
    advance()
  }
  assert.ok(!calls.some((c) => c.url.endsWith('?alt=media')))
  for (const bytes of [Buffer.from('<script>'), Buffer.concat([png, png]), png.subarray(0, 4)]) {
    data.bytes = bytes
    assert.equal((await current()).item.title, 'Title')
    advance()
  }
})

test('only missing files allow fallback; failures log only stage and status', async (t) => {
  const warn = t.mock.method(console, 'warn', () => {})
  for (const mediaOnly of [false, true]) {
    const { current, data, advance } = fixture([45678, 123, '', '', watch], photo)
    data.mediaOnly = mediaOnly
    for (const status of [404, 403, 429, 503]) {
      data.status = status
      const result = await current()
      if (status === 404) assert.equal(result.item.title, '123')
      else assert.equal(result, null)
      assert.deepEqual(warn.mock.calls.at(-1).arguments, [
        '[promo]',
        mediaOnly ? 'drive-media' : 'drive-metadata',
        status,
      ])
      advance()
    }
    data.offline = true
    assert.equal(await current(), null)
    assert.deepEqual(warn.mock.calls.at(-1).arguments, ['[promo]', 'drive-metadata', 'network'])
  }
})

test('caps Drive attempts instead of skipping unchecked candidates', async () => {
  const { current, data, calls } = fixture(clip, ...Array(7).fill(photo))
  data.meta.trashed = true
  assert.equal(await current(), null)
  assert.equal(calls.filter((c) => c.url.includes('/drive/v3/')).length, 5)
})
