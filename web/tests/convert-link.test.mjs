import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { JSDOM } from 'jsdom'

const script = await readFile(new URL('../runtime/client/convert-link.js', import.meta.url), 'utf8')
const card = `<article class="sf-work-card-convert">
  <button class="sf-work-visual"></button>
  <button class="sf-work-body"><span class="sf-card-title">문서 변환</span></button>
</article>`

for (const late of [false, true]) {
  test(`conversion tutorial and open action stay separate (late mount: ${late})`, async (t) => {
    const { window } = new JSDOM(late ? '' : card, { runScripts: 'outside-only' })
    t.after(() => window.close())
    const { document } = window
    const opened = []
    window.Function('window', script)({ top: { location: { assign: (url) => opened.push(url) } } })
    if (late) document.body.innerHTML = card
    await Promise.resolve()
    assert.equal(document.querySelector('.sf-card-title').textContent, '똑딱변환')
    assert.equal(document.querySelector('iframe'), null)
    const preview = document.querySelector('.sf-work-video-preview')
    assert.equal(preview.getAttribute('aria-label'), '똑딱변환 사용법 영상 재생')
    const link = document.querySelector('.sf-work-youtube')
    assert.equal(link.href, 'https://www.youtube.com/watch?v=e57qD-8DrYc&t=3s')
    assert.equal(link.target, '_blank')
    preview.querySelector('svg').dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    const frame = document.querySelector('iframe')
    const url = new URL(frame.src)
    assert.equal(url.origin + url.pathname, 'https://www.youtube.com/embed/e57qD-8DrYc')
    assert.equal(url.searchParams.get('start'), '3')
    assert.equal(url.searchParams.get('autoplay'), '1')
    assert.deepEqual(opened, [])
    document.querySelector('.sf-card-title').click()
    assert.deepEqual(opened, ['/ttokconvert'])
  })
}
