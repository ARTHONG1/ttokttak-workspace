import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { JSDOM } from 'jsdom'

const source = await readFile(
  new URL('../runtime/client/announcements.js', import.meta.url),
  'utf8',
)
const id = 'promo-' + 'a'.repeat(64)
const poster = { id, title: '<b>제목</b>', body: '내용', imageUrl: `/__web/promo-media/${id}` }
const video = { id, title: '영상', body: '', youtubeUrl: 'https://youtube.com/shorts/abcdefghijk' }
const notice = { id: 'old', title: '공지', placements: ['app', 'home'], enabled: true }

// Simulate a new document for every visit; no requests to the sheet or YouTube.
async function visit(t, path, item, options = {}) {
  const placement = path === '/intro' ? 'home' : 'app'
  const { window } = new JSDOM(`<html data-popup-placement="${placement}"><body></body></html>`, {
    url: `https://example.org${path}`,
    runScripts: 'outside-only',
    pretendToBeVisual: true,
  })
  t.after(() => window.close())
  const requests = []
  window.fetch = async (url) => {
    requests.push(url)
    const data = url === '/__web/promo.json' ? { item } : { version: 1, items: [notice] }
    return { ok: true, json: async () => data }
  }
  window.ResizeObserver = class {
    observe() {}
    disconnect() {}
  }
  window.HTMLDialogElement.prototype.showModal = function () {
    this.open = true
    this.style.maxHeight = '700px'
  }
  window.HTMLDialogElement.prototype.close = function () {
    this.open = false
    this.dispatchEvent(new window.Event('close'))
  }
  Object.defineProperty(window.Element.prototype, 'clientWidth', { value: options.width ?? 600 })
  window.HTMLImageElement.prototype.decode = async function () {
    if (options.broken) throw new Error('decode failed')
    Object.defineProperties(this, { naturalWidth: { value: 1000 }, naturalHeight: { value: 4000 } })
  }
  if (options.legacySeen) window.sessionStorage.setItem(`pp-seen:${id}`, '1')
  if (options.hidden) window.localStorage.setItem(`pp-hide:${id}`, options.hidden)
  if (options.dialog)
    window.document.body.appendChild(window.document.createElement('dialog')).open = true
  window.eval(source.replace('export function showPopup', 'function showPopup'))
  await new Promise((resolve) => setImmediate(resolve))
  return { window, requests, find: (selector) => window.document.querySelector(selector) }
}

test('prefers a poster over a notice and shows it on the next visit after closing', async (t) => {
  const { window, find } = await visit(t, '/', { ...poster, buttonUrl: 'https://example.net' })
  const promo = find('.pp-promo')
  assert.equal(find('.pp-title').textContent, poster.title)
  assert.equal(find('.pp-title b'), null)
  assert.equal(promo.style.getPropertyValue('--pp-ratio'), '0.25')
  assert.equal(find('.pp-link').rel, 'noopener noreferrer')
  find('.pp-zoom').click()
  assert.ok(promo.classList.contains('pp-enlarged'))
  find('.pp-zoom').click()
  assert.ok(!promo.classList.contains('pp-enlarged'))
  find('.pp-close').click()
  assert.equal(find('dialog'), null)
  assert.equal(window.sessionStorage.length, 0)
  assert.equal(window.localStorage.length, 0)
  for (const path of ['/', '/saenggibu']) {
    const next = await visit(t, path, poster, { legacySeen: true })
    assert.ok(next.find('.pp-promo'), path)
  }
})

test('hides only the selected promo across apps for the current Seoul day', async (t) => {
  const { window, find } = await visit(t, '/', poster)
  find('.pp-hide input').click()
  find('.pp-promo').dispatchEvent(new window.Event('cancel'))
  assert.equal(find('dialog'), null)
  const hidden = window.localStorage.getItem(`pp-hide:${id}`)
  assert.equal(hidden, new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Seoul' }))
  for (const path of ['/', '/saenggibu', '/app?open=quiz']) {
    const next = await visit(t, path, poster, { hidden })
    assert.equal(next.find('.pp-title').textContent, notice.title)
  }
  const newer = await visit(t, '/app', { ...video, id: 'promo-' + 'b'.repeat(64) }, { hidden })
  assert.ok(newer.find('.pp-promo'))
  const expired = await visit(t, '/saenggibu', poster, { hidden: '2000-01-01' })
  assert.ok(expired.find('.pp-promo'))
})

test('shows long and multiline copy before the poster, without requiring a click', async (t) => {
  const body = '본문 '.repeat(60) + '\n끝'
  const { find } = await visit(t, '/', { ...poster, body })
  const text = find('.pp-content > .pp-body')
  assert.equal(text.textContent, body)
  assert.equal(text.previousElementSibling, find('.pp-title'))
  assert.equal(text.nextElementSibling, find('.pp-media'))
  assert.equal(find('details'), null)
})

test('explicit preview ignores dismissals without changing normal visits', async (t) => {
  const path = '/?promoPreview=1'
  const hidden = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Seoul' })
  const { window, find } = await visit(t, path, poster, { hidden, legacySeen: true })
  assert.ok(find('.pp-promo'))
  assert.equal(find('.pp-hide'), null)
  find('.pp-close').click()
  assert.equal(window.localStorage.getItem(`pp-hide:${id}`), hidden)
  const fresh = await visit(t, path, poster)
  assert.equal(fresh.window.sessionStorage.length, 0)
  assert.equal((await visit(t, path, null)).find('dialog'), null)
  assert.equal((await visit(t, path + '&nopopup=1', poster)).find('dialog'), null)
})

test('limits the feed to web entry pages and skips promotions during another dialog', async (t) => {
  for (const path of [
    '/app?open=quiz',
    '/app?open=organize',
    '/app?open=convert',
    '/ttokrename/',
    '/ttokpumui',
    '/ttoksign',
  ]) {
    assert.ok((await visit(t, path, poster)).find('.pp-promo'), path)
  }
  for (const path of [
    '/intro',
    '/app?new=docx',
    '/app?openPendingFile=1',
    '/app?open=other',
    '/other',
    '/?nopopup=1',
    '/?embed=1',
  ]) {
    const { requests } = await visit(t, path, poster)
    assert.ok(!requests.includes('/__web/promo.json'), path)
  }
  assert.equal((await visit(t, '/', poster, { dialog: true })).find('.pp-promo'), null)
})

test('uses a privacy-enhanced player or a direct link when the player cannot fit', async (t) => {
  const shorts = await visit(t, '/', video)
  assert.equal(shorts.find('.pp-promo').style.getPropertyValue('--pp-ratio'), String(9 / 16))
  assert.equal(
    shorts.find('iframe').src,
    'https://www.youtube-nocookie.com/embed/abcdefghijk?autoplay=0&rel=0',
  )
  const watch = { ...video, youtubeUrl: 'https://youtu.be/abcdefghijk?si=unused' }
  const wide = await visit(t, '/', watch)
  assert.equal(wide.find('.pp-promo').style.getPropertyValue('--pp-ratio'), String(16 / 9))
  const small = await visit(t, '/', watch, { width: 320 })
  assert.equal(small.find('iframe'), null)
  assert.equal(small.find('.pp-youtube').href, 'https://www.youtube.com/watch?v=abcdefghijk')
})

test('keeps the old popup path on invalid media, and never uses an unsafe CTA', async (t) => {
  for (const item of [
    null,
    { ...poster, id: 'bad' },
    { ...poster, ...video },
    { ...poster, imageUrl: 'https://example.org/x' },
    { ...video, youtubeUrl: 'https://youtube.com.example.org/watch?v=abcdefghijk' },
  ]) {
    const { find } = await visit(t, '/', item)
    assert.equal(find('.pp-title').textContent, notice.title)
  }
  const broken = await visit(t, '/', poster, { broken: true })
  assert.equal(broken.find('.pp-title').textContent, notice.title)
  for (const buttonUrl of [
    'javascript:alert(1)',
    'https://user:secret@example.org',
    '//example.org',
  ]) {
    const { find } = await visit(t, '/', { ...poster, buttonUrl })
    assert.ok(find('.pp-promo'))
    assert.equal(find('.pp-link'), null)
  }
})
