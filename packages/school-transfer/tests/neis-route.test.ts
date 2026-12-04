// @ts-expect-error jsdom ships no types in this workspace
import { JSDOM } from 'jsdom'
import { describe, expect, it } from 'vitest'
import { inspectScreen, type Inspect } from '../src/neis-route'

/**
 * inspectScreen as the extension runs it: its own source, evaluated inside the page. The
 * roster's way ends with the download press and the 다운로드 사유 box NEIS may ask for.
 */
const ROSTER: Inspect['route'] = {
  path: [['학급담임'], ['학적'], ['학급명렬표']],
  titles: ['학급명렬표'],
  tabs: [],
  headings: ['성명'],
  download: ['엑셀'],
}

function page(body: string) {
  const dom = new JSDOM('<!doctype html><body>' + body + '</body>', {
    url: 'https://ice.neis.go.kr/jsp/main.jsp',
    runScripts: 'outside-only',
  })
  // jsdom lays nothing out: every element counts as shown
  dom.window.Element.prototype.getClientRects = function () {
    return [{}] as unknown as DOMRectList
  }
  dom.window.getComputedStyle = () => ({ visibility: 'visible' }) as CSSStyleDeclaration
  // nor does it know innerText, which NEIS's controls are read by
  Object.defineProperty(dom.window.HTMLElement.prototype, 'innerText', {
    get(this: HTMLElement) {
      return this.textContent
    },
  })
  const inspect = (args: Partial<Inspect>) =>
    dom.window.eval(
      '(' +
        inspectScreen.toString() +
        ')(' +
        JSON.stringify({ route: ROSTER, seen: [], first: '', ...args }) +
        ')',
    ) as ReturnType<typeof inspectScreen>
  return { dom, inspect }
}

const SCREEN =
  '<h2>학급명렬표</h2><button>조회</button><button>엑셀</button>' +
  '<div class="cl-grid"><div role="columnheader">성명</div><div class="cl-grid-row"><div role="gridcell">1</div></div></div>'

describe('the way to the class roster', () => {
  it('presses 조회 before there are rows, then the download button', () => {
    expect(
      page('<h2>학급명렬표</h2><button>조회</button><button>엑셀</button>').inspect({}).action?.key,
    ).toBe('query')
    expect(page(SCREEN).inspect({}).action).toMatchObject({ key: 'download', label: '엑셀' })
  })

  it('writes the 다운로드 사유 and confirms it, then is done', () => {
    const dialog =
      '<div role="dialog"><span>다운로드 사유</span><textarea></textarea><button>확인</button></div>'
    const { dom, inspect } = page(SCREEN + dialog)
    expect(inspect({ seen: ['download'] }).hint).toMatch('다운로드 사유')
    expect(inspect({ seen: ['download'], reason: '학교생활기록부 작성' }).action?.key).toBe(
      'reason',
    )
    inspect({ seen: ['download'], reason: '학교생활기록부 작성', execute: 'reason' })
    expect(dom.window.document.querySelector('textarea')!.value).toBe('학교생활기록부 작성')
    expect(inspect({ seen: ['download', 'reason'] }).action?.key).toBe('reason-ok')
    expect(page(SCREEN).inspect({ seen: ['download'] }).ready).toBe(true)
  })
})
