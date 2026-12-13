/** @vitest-environment jsdom */
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, expect, it, vi } from 'vitest'
import { LocaleProvider } from '../src/renderer/src/locale'
import { SchoolRecord } from '../src/renderer/src/record/SchoolRecord'
import { TtokSign } from '../src/renderer/src/sign/TtokSign'
import { ProposalGenerator } from '../src/renderer/src/SpecialFeatures'

vi.mock('pdfjs-dist/legacy/build/pdf.mjs', () => ({ GlobalWorkerOptions: {} }))

afterEach(() => {
  delete document.documentElement.dataset.edition
})

for (const Page of [SchoolRecord, TtokSign, ProposalGenerator]) {
  const render = () => {
    const host = document.createElement('div')
    host.innerHTML = renderToStaticMarkup(
      createElement(LocaleProvider, {
        initial: 'ko',
        children: createElement(Page, { onBack: vi.fn(), showAiPicker: false }),
      }),
    )
    return host
  }

  if (Page === SchoolRecord) {
    it('keeps the school record toolbar first without a maker banner', () => {
      document.documentElement.dataset.edition = 'web'
      const host = render()
      expect(host.querySelector('.web-maker')).toBeNull()
      expect(host.querySelector('.sr-page > .sf-page-bar:first-child')).not.toBeNull()
    })
    continue
  }

  it(`${Page.name}: 웹에서만 화면 맨 위에 두 링크를 한 번 표시한다`, () => {
    expect(render().querySelector('.web-maker')).toBeNull()
    document.documentElement.dataset.edition = 'web'
    const host = render()
    expect(host.querySelectorAll('.web-maker')).toHaveLength(1)
    const links = [
      ...host.querySelectorAll<HTMLAnchorElement>('.sf-page > .web-maker:first-child a'),
    ]
    expect(links.map((link) => link.href)).toEqual([
      'https://classddok.com/about',
      'https://www.instagram.com/ace_teachers/',
    ])
    expect(links[0].textContent).toContain('개발자 AI찬우쌤')
    expect(links[1].textContent).toContain('ACE 연구회')
    for (const link of links) {
      expect(link.target).toBe('_blank')
      expect(link.relList.contains('noopener')).toBe(true)
      expect(link.relList.contains('noreferrer')).toBe(true)
    }
  })
}
