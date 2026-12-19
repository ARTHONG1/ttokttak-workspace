/** @vitest-environment jsdom */
import { afterEach, expect, it } from 'vitest'
import { webLightPage } from '../src/renderer/src/SpecialFeatures'

afterEach(() => {
  delete document.documentElement.dataset.edition
  window.history.replaceState(null, '', '/')
})

it('sends 똑딱퀴즈 and 똑딱파일명 on the web to their light pages', () => {
  document.documentElement.dataset.edition = 'web'
  window.history.replaceState(null, '', '/app')
  expect(webLightPage('quiz')).toBe('/ttokquiz')
  expect(webLightPage('rename')).toBe('/ttokrename')
  // the other tools still open inside the work space
  for (const id of ['proposal', 'sign', 'convert', 'organize', 'record'] as const) {
    expect(webLightPage(id)).toBeNull()
  }
  expect(webLightPage(null)).toBeNull()
})

it('keeps 똑딱퀴즈 inside the desktop app', () => {
  document.documentElement.dataset.edition = 'desktop'
  expect(webLightPage('quiz')).toBeNull()
})

it('does not bounce when /ttokquiz itself serves the whole app (WEB_QUIZ_LIGHT=0)', () => {
  document.documentElement.dataset.edition = 'web'
  window.history.replaceState(null, '', '/ttokquiz/')
  expect(webLightPage('quiz')).toBeNull()
})
