import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright-core'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { findBrowser } from '../src/main/neis-driver'
import {
  Neis0135Driver,
  NeisSettingsStore,
  neis0135Request,
  type Neis0135DriverOptions,
} from '../src/main/neis-0135'
import { buildRecordPackage, type RecordPackage } from '../src/shared/record-package'

/**
 * 0.13.9 무확장 나이스 전송 엔진 실제 Chromium 통합 테스트.
 * 모든 요청은 Playwright context.route()로 로컬 HTML을 응답하며 실제 학교/교육청 서버에 접속하지 않는다.
 */

const browserPath =
  findBrowser() ?? (existsSync(chromium.executablePath()) ? chromium.executablePath() : undefined)

let browser: Browser
const contexts: BrowserContext[] = []
const tempDirs: string[] = []

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'saenggibu-0135-test-'))
  tempDirs.push(dir)
  return dir
}

/**
 * eXBuilder6 스타일 가짜 그리드를 그리는 인라인 HTML 생성기.
 * - insertTextOnly: true일 때 textarea.value 직접 대입을 무시하고
 *   document.execCommand('insertText') 이벤트로 들어온 내용만 커밋한다.
 * - 인접 Byte 칸을 NEIS UTF-8 바이트 계산(한글 3바이트, ASCII 1바이트)으로 자동 갱신한다.
 */
function neisGridScript(options: {
  heading: string
  nameHeader?: string
  rows: { name: string; text?: string }[]
  insertTextOnly?: boolean
  virtualScroll?: boolean
  initialSelected?: number
}): string {
  return `
  (function() {
    const opts = ${JSON.stringify(options)};
    function neisBytes(str) {
      let total = 0;
      for (const ch of String(str || '')) total += ch.charCodeAt(0) > 0x7f ? 3 : 1;
      return total;
    }
    const state = {
      rows: opts.rows.map((r) => ({ name: r.name, text: r.text || '' })),
      selected: typeof opts.initialSelected === 'number' ? opts.initialSelected : -1,
      committedCount: 0,
      usedInsertText: 0,
    };
    window.__fakeNeisState = state;

    window.renderFakeGrid = function(host, customRows) {
      if (customRows) state.rows = customRows.map((r) => ({ name: r.name, text: r.text || '' }));
      host.innerHTML = '';
      const grid = document.createElement('div');
      grid.className = 'cl-grid';
      grid.setAttribute('role', 'grid');
      grid.style.cssText = 'border:1px solid #cbd5e1;width:720px;font:14px sans-serif;';

      const header = document.createElement('div');
      header.className = 'cl-grid-header';
      header.style.cssText = 'display:grid;grid-template-columns:120px 480px 120px;background:#f1f5f9;font-weight:700;';
      [
        { idx: '1', label: opts.nameHeader || '성명' },
        { idx: '2', label: opts.heading },
        { idx: '3', label: 'Byte' },
      ].forEach((col) => {
        const c = document.createElement('div');
        c.className = 'cl-grid-cell';
        c.setAttribute('role', 'columnheader');
        c.setAttribute('aria-colindex', col.idx);
        c.style.cssText = 'padding:8px;border-right:1px solid #e2e8f0;';
        c.textContent = col.label;
        header.appendChild(c);
      });
      grid.appendChild(header);

      const scroller = document.createElement('div');
      scroller.className = 'cl-grid-detail';
      if (opts.virtualScroll) {
        scroller.style.cssText = 'height:88px;overflow-y:auto;position:relative;';
      }
      grid.appendChild(scroller);

      let lastTop = -1;
      function renderVisibleRows(force) {
        const top = opts.virtualScroll ? Math.floor(scroller.scrollTop / 44) : 0;
        if (opts.virtualScroll && !force && top === lastTop) return;
        lastTop = top;
        scroller.innerHTML = '';
        const visibleIndices = opts.virtualScroll
          ? state.rows
              .map((_, i) => i)
              .filter((i) => i >= Math.max(0, top) && i <= Math.min(state.rows.length - 1, top + 1))
          : state.rows.map((_, i) => i);

        if (opts.virtualScroll) {
          const spacerTop = document.createElement('div');
          spacerTop.style.height = (visibleIndices[0] || 0) * 44 + 'px';
          scroller.appendChild(spacerTop);
        }

        visibleIndices.forEach((idx) => {
          const item = state.rows[idx];
          const row = document.createElement('div');
          row.className = 'cl-grid-row' + (state.selected === idx ? ' cl-selected' : '');
          row.setAttribute('role', 'row');
          row.setAttribute('aria-rowindex', String(idx + 2));
          if (state.selected === idx) row.setAttribute('aria-selected', 'true');
          row.style.cssText = 'display:grid;grid-template-columns:120px 480px 120px;min-height:44px;border-top:1px solid #e2e8f0;';

          const nameCell = document.createElement('div');
          nameCell.setAttribute('role', 'gridcell');
          nameCell.setAttribute('aria-colindex', '1');
          nameCell.style.cssText = 'padding:8px;border-right:1px solid #e2e8f0;';
          nameCell.textContent = item.name;

          const textCell = document.createElement('div');
          textCell.setAttribute('role', 'gridcell');
          textCell.setAttribute('aria-colindex', '2');
          textCell.tabIndex = -1;
          textCell.style.cssText = 'padding:8px;border-right:1px solid #e2e8f0;';
          textCell.textContent = item.text;

          const byteCell = document.createElement('div');
          byteCell.setAttribute('role', 'gridcell');
          byteCell.setAttribute('aria-colindex', '3');
          byteCell.style.cssText = 'padding:8px;';
          byteCell.textContent = neisBytes(item.text) + ' Byte';

          const selectRow = () => {
            state.selected = idx;
            grid.querySelectorAll('.cl-grid-row').forEach((r) => {
              r.classList.remove('cl-selected');
              r.removeAttribute('aria-selected');
            });
            row.classList.add('cl-selected');
            row.setAttribute('aria-selected', 'true');
          };

          const openCellEditor = () => {
            selectRow();
            if (textCell.querySelector('textarea')) return;
            const initialText = item.text;
            let draft = initialText;
            const editor = document.createElement('textarea');
            editor.className = 'cl-text';
            editor.style.cssText = 'width:100%;height:36px;';
            editor.value = initialText;
            editor.addEventListener('input', (ev) => {
              if (opts.insertTextOnly) {
                if (
                  ev.inputType === 'insertText' ||
                  ev.inputType === 'deleteContentBackward' ||
                  ev.inputType === 'deleteByCut'
                ) {
                  draft = editor.value;
                  if (ev.inputType === 'insertText') state.usedInsertText++;
                }
              } else {
                draft = editor.value;
              }
            });
            const commit = () => {
              if (!editor.isConnected) return;
              item.text = draft;
              state.committedCount++;
              textCell.textContent = item.text;
              byteCell.textContent = neisBytes(item.text) + ' Byte';
            };
            editor.addEventListener('blur', commit);
            textCell.textContent = '';
            textCell.appendChild(editor);
            editor.focus();
          };

          nameCell.addEventListener('click', selectRow);
          textCell.addEventListener('click', selectRow);
          textCell.addEventListener('dblclick', openCellEditor);
          textCell.addEventListener('keydown', (ev) => {
            if (ev.key === 'F2') {
              ev.preventDefault();
              openCellEditor();
            }
          });

          row.append(nameCell, textCell, byteCell);
          scroller.appendChild(row);
        });

        if (opts.virtualScroll) {
          const lastIdx = visibleIndices[visibleIndices.length - 1] ?? 0;
          const spacerBottom = document.createElement('div');
          spacerBottom.style.height = Math.max(0, state.rows.length - 1 - lastIdx) * 44 + 'px';
          scroller.appendChild(spacerBottom);
        }
      }

      if (opts.virtualScroll) {
        scroller.addEventListener('scroll', () => renderVisibleRows(false));
      }

      grid.addEventListener('keydown', (ev) => {
        if ((ev.key === 'Tab' || ev.key === 'ArrowDown') && state.selected < state.rows.length - 1) {
          ev.preventDefault();
          state.selected++;
          if (opts.virtualScroll) scroller.scrollTop = state.selected * 44;
          renderVisibleRows(true);
        }
      });

      renderVisibleRows(true);
      host.appendChild(grid);
      return grid;
    };
  })();
  `
}

beforeAll(async () => {
  if (!browserPath) return
  browser = await chromium.launch({ executablePath: browserPath, headless: true })
})

afterEach(async () => {
  while (contexts.length) {
    const ctx = contexts.pop()
    await ctx?.close().catch(() => undefined)
  }
  while (tempDirs.length) {
    const dir = tempDirs.pop()
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
})

afterAll(async () => {
  await browser?.close().catch(() => undefined)
})

async function makeContext(routes: Record<string, string>): Promise<BrowserContext> {
  const ctx = await browser.newContext()
  contexts.push(ctx)
  await ctx.route('**/*', (route) => {
    const url = route.request().url()
    for (const [prefix, html] of Object.entries(routes)) {
      if (url.startsWith(prefix)) {
        return route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: html })
      }
    }
    return route.fulfill({
      status: 200,
      contentType: 'text/html; charset=utf-8',
      body: '<!doctype html><html><body>empty</body></html>',
    })
  })
  return ctx
}

function makeDriver(
  ctx: BrowserContext,
  settingsDir: string,
  extra: Partial<Neis0135DriverOptions> = {},
): { driver: Neis0135Driver; store: NeisSettingsStore } {
  const store = extra.store ?? new NeisSettingsStore(settingsDir, { iterations: 1000 })
  const driver = new Neis0135Driver(
    {
      userDataDir: join(settingsDir, 'browser'),
      settingsDir,
      store,
      waitTimeoutMs: 12_000,
      navTimeoutMs: 10_000,
      pollMs: 60,
      portalFallbackMs: 350,
      autoConfirm: true,
      ...extra,
    },
    async () => ctx,
  )
  return { driver, store }
}

describe.skipIf(!browserPath)('0.13.9 무확장 나이스 전송 실제 Chromium 통합 시험', () => {
  it('메뉴 정규화·hover 메뉴·탭 선택·execCommand(insertText) 전용 그리드·Byte 검증을 통과한다', async () => {
    const html = `<!doctype html><html lang="ko"><meta charset="utf-8"><body>
      <nav id="menu" style="display:flex;gap:8px;margin-bottom:12px;">
        <button id="m-all">전체메뉴</button>
        <div id="m-homeroom" role="menuitem" style="display:none;padding:4px 8px;border:1px solid #ccc">
          학급담임 1단계 메뉴 항목
        </div>
        <div id="m-life" role="menuitem" style="display:none;padding:4px 8px;border:1px solid #ccc">
          학생생활 2단계 메뉴 항목
        </div>
        <div id="m-beh" role="menuitem" style="display:none;padding:4px 8px;border:1px solid #ccc">
          행동특성및종합의견
        </div>
      </nav>
      <main id="screen" style="display:none;">
        <div class="cl-tabfolder-header" role="tablist" style="display:flex;gap:8px;margin-bottom:8px;">
          <div class="cl-tabfolder-item cl-selected" role="tab" aria-label="선택됨, 행동특성및종합의견">
            선택됨, 행동특성및종합의견
          </div>
        </div>
        <div class="cl-tabfolder-header" role="tablist" style="display:flex;gap:8px;margin-bottom:8px;">
          <div id="tab-log" class="cl-tabfolder-item cl-selected" role="tab">누가기록</div>
          <div id="tab-record" class="cl-tabfolder-item" role="tab">학생부자료기록</div>
        </div>
        <div id="grid-host"></div>
      </main>
      <script>${neisGridScript({
        nameHeader: '▲ 성명',
        heading: '▽ 행동특성및종합의견',
        rows: [{ name: '김하늘' }, { name: '이바다' }],
        insertTextOnly: true,
      })}</script>
      <script>
        let hoveredHomeroom = false;
        document.getElementById('m-all').addEventListener('click', () => {
          document.getElementById('m-homeroom').style.display = 'inline-block';
        });
        document.getElementById('m-homeroom').addEventListener('pointerover', () => {
          hoveredHomeroom = true;
        });
        document.getElementById('m-homeroom').addEventListener('click', () => {
          if (hoveredHomeroom) document.getElementById('m-life').style.display = 'inline-block';
        });
        document.getElementById('m-life').addEventListener('click', () => {
          document.getElementById('m-beh').style.display = 'inline-block';
        });
        document.getElementById('m-beh').addEventListener('click', () => {
          document.getElementById('screen').style.display = 'block';
        });
        document.getElementById('tab-record').addEventListener('click', () => {
          document.getElementById('tab-log').classList.remove('cl-selected');
          document.getElementById('tab-record').classList.add('cl-selected');
          window.renderFakeGrid(document.getElementById('grid-host'));
        });
      </script>
    </body></html>`

    const ctx = await makeContext({ 'https://ice.neis.go.kr/': html })
    const page: Page = await ctx.newPage()
    await page.goto('https://ice.neis.go.kr/')

    const dir = makeTempDir()
    const { driver } = makeDriver(ctx, dir)
    const pkg: RecordPackage = {
      ...buildRecordPackage({
        mode: 'behavior',
        title: '행동특성 및 종합의견',
        students: [
          { name: '김하늘', text: '학급 규칙을 잘 지키며 친구를 배려함.' },
          { name: '이바다', text: '모둠 활동에서 의견을 경청하고 협력함.' },
        ],
      }),
      destination: { screen: 'behavior' },
    }

    const res = await driver.send(pkg)
    expect(res).toMatchObject({ ok: true, written: 2, next: 2 })
    const state = await page.evaluate(() => (window as any).__fakeNeisState)
    expect(state.usedInsertText).toBeGreaterThanOrEqual(2)
    expect(state.rows[0].text).toBe('학급 규칙을 잘 지키며 친구를 배려함.')
    expect(state.rows[1].text).toBe('모둠 활동에서 의견을 경청하고 협력함.')

    // 진단 로그에 학생 이름이나 기록 본문이 절대 포함되지 않아야 한다
    const diag = driver.getLastDiagnostic()
    expect(diag?.ok).toBe(true)
    expect(diag?.engine).toBe('0.13.9-direct')
    const diagJson = JSON.stringify(diag)
    expect(diagJson).not.toContain('김하늘')
    expect(diagJson).not.toContain('이바다')
    expect(diagJson).not.toContain('학급 규칙을 잘 지키며')
  })

  it('커스텀 [role=combobox] 과목 선택·조회·MutationObserver 갱신·로딩 마스크 대기를 거쳐 입력한다', async () => {
    const html = `<!doctype html><html lang="ko"><meta charset="utf-8"><body>
      <div class="cl-tabfolder-header" role="tablist">
        <div class="cl-tabfolder-item cl-selected" role="tab">선택됨, 과목별세부능력및특기사항</div>
      </div>
      <div style="display:flex;gap:8px;margin:10px 0;align-items:center;">
        <div id="subj-combo" role="combobox" aria-label="과목" aria-expanded="false" aria-controls="subj-list"
             style="padding:6px 12px;border:1px solid #94a3b8;cursor:pointer;">수학</div>
        <button id="btn-query" type="button">조회</button>
      </div>
      <div id="subj-list" role="listbox" style="display:none;border:1px solid #94a3b8;width:120px;">
        <div role="option" data-val="수학" style="padding:4px 8px;">수학</div>
        <div role="option" data-val="국어" style="padding:4px 8px;">국어</div>
      </div>
      <div id="grid-host"></div>
      <script>${neisGridScript({
        heading: '세부능력및특기사항',
        rows: [{ name: '김하늘', text: '수학 기존글.' }],
      })}</script>
      <script>
        let chosen = '수학';
        const host = document.getElementById('grid-host');
        let grid = window.renderFakeGrid(host);
        const combo = document.getElementById('subj-combo');
        const list = document.getElementById('subj-list');

        combo.addEventListener('click', () => {
          const open = list.style.display === 'none';
          list.style.display = open ? 'block' : 'none';
          combo.setAttribute('aria-expanded', open ? 'true' : 'false');
        });
        list.querySelectorAll('[role=option]').forEach((opt) => {
          opt.addEventListener('click', () => {
            chosen = opt.getAttribute('data-val');
            combo.textContent = chosen;
            list.style.display = 'none';
            combo.setAttribute('aria-expanded', 'false');
          });
        });
        document.getElementById('btn-query').addEventListener('click', () => {
          window.__queriedSubject = chosen;
          const mask = document.createElement('div');
          mask.className = 'cl-loadmask';
          mask.textContent = '조회 중';
          grid.appendChild(mask);
          setTimeout(() => {
            grid = window.renderFakeGrid(host, [
              { name: '김하늘', text: '' },
              { name: '이바다', text: '' },
            ]);
            const stillMask = document.createElement('div');
            stillMask.className = 'cl-loadmask';
            stillMask.textContent = '마무리 중';
            grid.appendChild(stillMask);
            setTimeout(() => stillMask.remove(), 120);
          }, 150);
        });
      </script>
    </body></html>`

    const ctx = await makeContext({ 'https://ice.neis.go.kr/': html })
    const page = await ctx.newPage()
    await page.goto('https://ice.neis.go.kr/')

    const dir = makeTempDir()
    const { driver } = makeDriver(ctx, dir)
    const pkg: RecordPackage = {
      ...buildRecordPackage({
        mode: 'subject',
        title: '국어',
        students: [
          { name: '김하늘', text: '독서 토론에서 근거를 들어 발표함.' },
          { name: '이바다', text: '글의 중심 생각을 정확히 파악함.' },
        ],
      }),
      destination: { screen: 'subject', subject: '국어' },
    }

    const res = await driver.send(pkg)
    expect(res).toMatchObject({ ok: true, written: 2, next: 2 })
    expect(await page.evaluate(() => (window as any).__queriedSubject)).toBe('국어')
    const rows = await page.evaluate(() => (window as any).__fakeNeisState.rows)
    expect(rows[0].text).toBe('독서 토론에서 근거를 들어 발표함.')
    expect(rows[1].text).toBe('글의 중심 생각을 정확히 파악함.')
  })

  it('교과 세특은 이어붙이기·중복 건너뛰기를, 행발은 기존 기록 보호(kept)를 수행한다', async () => {
    const subjectHtml = `<!doctype html><html lang="ko"><meta charset="utf-8"><body>
      <div id="grid-host"></div>
      <script>${neisGridScript({
        heading: '세부능력및특기사항',
        rows: [
          { name: '김하늘', text: '1학기 기존 세특.' },
          { name: '이바다', text: '이미 들어간 문장.' },
        ],
        initialSelected: 0,
      })}</script>
      <script>window.renderFakeGrid(document.getElementById('grid-host'));</script>
    </body></html>`

    const ctx1 = await makeContext({ 'https://ice.neis.go.kr/': subjectHtml })
    const page1 = await ctx1.newPage()
    await page1.goto('https://ice.neis.go.kr/')
    const { driver: d1 } = makeDriver(ctx1, makeTempDir())

    const res1 = await d1.send(
      buildRecordPackage({
        mode: 'subject',
        title: '과학',
        students: [
          { name: '김하늘', text: '2학기 추가 세특.' },
          { name: '이바다', text: '이미 들어간 문장.' },
        ],
      }),
    )
    expect(res1).toMatchObject({ ok: true, written: 1 })
    if (res1.ok) expect(res1.message).toContain('건너뛴 학생 1명')
    const rows1 = await page1.evaluate(() => (window as any).__fakeNeisState.rows)
    expect(rows1[0].text).toBe('1학기 기존 세특. 2학기 추가 세특.')
    expect(rows1[1].text).toBe('이미 들어간 문장.')

    const behHtml = `<!doctype html><html lang="ko"><meta charset="utf-8"><body>
      <div id="grid-host"></div>
      <script>${neisGridScript({
        heading: '행동특성및종합의견',
        rows: [
          { name: '김하늘', text: '기존에 직접 쓴 행발.' },
          { name: '이바다', text: '' },
        ],
        initialSelected: 0,
      })}</script>
      <script>window.renderFakeGrid(document.getElementById('grid-host'));</script>
    </body></html>`

    const ctx2 = await makeContext({ 'https://ice.neis.go.kr/': behHtml })
    const page2 = await ctx2.newPage()
    await page2.goto('https://ice.neis.go.kr/')
    const { driver: d2 } = makeDriver(ctx2, makeTempDir())

    const res2 = await d2.send(
      buildRecordPackage({
        mode: 'behavior',
        title: '행발',
        students: [
          { name: '김하늘', text: '덮어쓰면 안 되는 새 행발.' },
          { name: '이바다', text: '밝고 성실하게 생활함.' },
        ],
      }),
    )
    expect(res2).toMatchObject({ ok: true, written: 1 })
    if (res2.ok) expect(res2.message).toContain('김하늘')
    const rows2 = await page2.evaluate(() => (window as any).__fakeNeisState.rows)
    expect(rows2[0].text).toBe('기존에 직접 쓴 행발.')
    expect(rows2[1].text).toBe('밝고 성실하게 생활함.')
  })

  it('빈 이름 목록은 확인 대기 없이 표 첫 줄부터 가상 스크롤을 따라 즉시 자동 입력한다', async () => {
    const html = `<!doctype html><html lang="ko"><meta charset="utf-8"><body>
      <div id="grid-host"></div>
      <script>${neisGridScript({
        heading: '행동특성및종합의견',
        rows: [{ name: '학생A' }, { name: '학생B' }, { name: '학생C' }],
        virtualScroll: true,
      })}</script>
      <script>window.renderFakeGrid(document.getElementById('grid-host'));</script>
    </body></html>`

    const ctx = await makeContext({ 'https://ice.neis.go.kr/': html })
    const page = await ctx.newPage()
    await page.goto('https://ice.neis.go.kr/')
    const { driver } = makeDriver(ctx, makeTempDir(), { autoConfirm: false })

    const payload = JSON.stringify({
      ...buildRecordPackage({
        mode: 'behavior',
        title: '행발',
        students: [
          { name: '', text: '첫 번째 학생 기록.' },
          { name: '', text: '두 번째 학생 기록.' },
          { name: '', text: '세 번째 학생 기록.' },
        ],
      }),
      // 0.13.9: name이 없거나 null인 학생 항목도 허용한다
      students: [
        { text: '첫 번째 학생 기록.' },
        { name: null, text: '두 번째 학생 기록.' },
        { name: '', text: '세 번째 학생 기록.' },
      ],
    })

    const res = await neis0135Request(payload, driver)
    expect(res, JSON.stringify({ res, diag: driver.getLastDiagnostic() })).toMatchObject({
      ok: true,
      written: 3,
      next: 3,
    })
    const rows = await page.evaluate(() => (window as any).__fakeNeisState.rows)
    expect(rows.map((r: { text: string }) => r.text)).toEqual([
      '첫 번째 학생 기록.',
      '두 번째 학생 기록.',
      '세 번째 학생 기록.',
    ])
  })

  it('업무포털 PIN 자동 로그인 → 나이스 버튼 클릭 → 팝업 차단 시 직접 열기 폴백으로 전송을 완료한다', async () => {
    const portalHtml = `<!doctype html><html lang="ko"><meta charset="utf-8"><body>
      <form id="login-form">
        <input id="uid" type="text" placeholder="아이디" />
        <input id="upw" type="password" placeholder="비밀번호" />
        <button id="btn-login" type="button">로그인</button>
      </form>
      <nav id="top-nav" style="display:none;">
        <a id="neis-launch" href="#">나이스</a>
      </nav>
      <script>
        window.__portalLog = { submittedId: '', submittedPw: '', neisClicked: false };
        document.getElementById('btn-login').addEventListener('click', () => {
          window.__portalLog.submittedId = document.getElementById('uid').value;
          window.__portalLog.submittedPw = document.getElementById('upw').value;
          document.getElementById('login-form').style.display = 'none';
          document.getElementById('top-nav').style.display = 'block';
        });
        // 팝업 차단을 모사: 클릭만 기록하고 새 창은 열지 않는다 → directOpened 폴백 검증
        document.getElementById('neis-launch').addEventListener('click', (ev) => {
          ev.preventDefault();
          window.__portalLog.neisClicked = true;
        });
      </script>
    </body></html>`

    const neisHtml = `<!doctype html><html lang="ko"><meta charset="utf-8"><body>
      <div id="grid-host"></div>
      <script>${neisGridScript({
        heading: '행동특성및종합의견',
        rows: [{ name: '김하늘' }],
        initialSelected: 0,
      })}</script>
      <script>window.renderFakeGrid(document.getElementById('grid-host'));</script>
    </body></html>`

    const ctx = await makeContext({
      'https://ice.eduptl.kr/': portalHtml,
      'https://ice.neis.go.kr/': neisHtml,
    })

    const dir = makeTempDir()
    const store = new NeisSettingsStore(dir, { iterations: 1000 })
    store.setSettings({ office: 'ice' })
    await store.saveVault({ id: 'teacher01', password: 'pw-secret-123', pin: '246813' })
    const { driver } = makeDriver(ctx, dir, { store, portalFallbackMs: 350 })

    const res = await driver.send(
      buildRecordPackage({
        mode: 'behavior',
        title: '행발',
        students: [{ name: '김하늘', text: '포털 자동 진입 테스트 완료.' }],
      }),
    )
    expect(res).toMatchObject({ ok: true, written: 1, next: 1 })

    const portalPage = ctx.pages().find((p) => p.url().startsWith('https://ice.eduptl.kr/'))
    expect(portalPage).toBeDefined()
    const log = await portalPage!.evaluate(() => (window as any).__portalLog)
    expect(log).toEqual({
      submittedId: 'teacher01',
      submittedPw: 'pw-secret-123',
      neisClicked: true,
    })

    const neisPage = ctx.pages().find((p) => p.url().startsWith('https://ice.neis.go.kr/'))
    expect(neisPage).toBeDefined()
    const rows = await neisPage!.evaluate(() => (window as any).__fakeNeisState.rows)
    expect(rows[0].text).toBe('포털 자동 진입 테스트 완료.')
  })

  it('전송 중 취소 요청 시 즉시 중단하고 cancelled 단계를 보고한다', async () => {
    const portalHtml = `<!doctype html><html lang="ko"><meta charset="utf-8"><body>
      <form><input type="password" /></form>
    </body></html>`

    const ctx = await makeContext({ 'https://ice.eduptl.kr/': portalHtml })
    const dir = makeTempDir()
    const store = new NeisSettingsStore(dir, { iterations: 1000 })
    store.setSettings({ office: 'ice' })
    const { driver } = makeDriver(ctx, dir, { store })

    const stages: string[] = []
    const controller = new AbortController()
    const promise = driver.send(
      buildRecordPackage({
        mode: 'behavior',
        title: '행발',
        students: [{ name: '김하늘', text: '취소 테스트.' }],
      }),
      {
        signal: controller.signal,
        onStage: (s) => {
          stages.push(s)
          if (s === 'waiting-login') controller.abort()
        },
      },
    )

    const res = await promise
    expect(res.ok).toBe(false)
    expect(stages).toContain('cancelled')
  })

  it('neis0135Request는 빈 이름·동명이인을 허용하되 1,500바이트 초과는 차단한다', async () => {
    const seen: RecordPackage[] = []
    const stubDriver = {
      send: async (p: RecordPackage) => {
        seen.push(p)
        return { ok: true as const, written: p.students.length, next: p.students.length }
      },
    }

    const emptyAndDup = JSON.stringify(
      buildRecordPackage({
        mode: 'behavior',
        title: '행발',
        students: [
          { name: '', text: '첫 학생 글.' },
          { name: '김하늘', text: '동명이인 1.' },
          { name: '김하늘', text: '동명이인 2.' },
        ],
      }),
    )
    expect(await neis0135Request(emptyAndDup, stubDriver)).toMatchObject({ ok: true, written: 3 })
    expect(seen).toHaveLength(1)

    const overLimit = JSON.stringify(
      buildRecordPackage({
        mode: 'behavior',
        title: '행발',
        students: [{ name: '', text: '가'.repeat(501) }],
      }),
    )
    expect(await neis0135Request(overLimit, stubDriver)).toMatchObject({
      ok: false,
      message: expect.stringContaining('1,500바이트'),
    })

    // 초등 창체는 600자(1,800바이트) 허용 계약 유지
    const longActivity = JSON.stringify(
      buildRecordPackage({
        mode: 'activity',
        title: '진로',
        students: [{ name: '', text: '가'.repeat(600) }],
      }),
    )
    expect(await neis0135Request(longActivity, stubDriver)).toMatchObject({ ok: true, written: 1 })
  })

  it('readClass는 나이스 미열림 시 안내 메시지를 돌려준다', async () => {
    const ctx = await makeContext({
      'https://ice.eduptl.kr/': '<!doctype html><html><body>포털</body></html>',
    })
    const dir = makeTempDir()
    const store = new NeisSettingsStore(dir, { iterations: 1000 })
    store.setSettings({ office: 'ice' })
    const { driver } = makeDriver(ctx, dir, { store })

    const res = await driver.readClass()
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.message).toContain('누가기록')
  })

  it('입력 진행 중 패널의 × 닫기 버튼을 눌러도 멈추지 않고 즉시 취소되며 재전송이 가능하다', async () => {
    const html = `<!doctype html><html lang="ko"><meta charset="utf-8"><body>
      <div id="grid-host"></div>
      <script>${neisGridScript({
        heading: '행동특성및종합의견',
        rows: [
          { name: '김하늘' },
          { name: '이바다' },
          { name: '박솔' },
          { name: '정다온' },
        ],
      })}</script>
      <script>window.renderFakeGrid(document.getElementById('grid-host'));</script>
    </body></html>`

    const ctx = await makeContext({ 'https://ice.neis.go.kr/': html })
    const page = await ctx.newPage()
    await page.goto('https://ice.neis.go.kr/')
    const { driver } = makeDriver(ctx, makeTempDir())

    const pkg = buildRecordPackage({
      mode: 'behavior',
      title: '행발',
      students: [
        { name: '김하늘', text: '닫기 회귀 테스트 1.' },
        { name: '이바다', text: '닫기 회귀 테스트 2.' },
        { name: '박솔', text: '닫기 회귀 테스트 3.' },
        { name: '정다온', text: '닫기 회귀 테스트 4.' },
      ],
    })

    const stages: string[] = []
    const firstRun = driver.send(pkg, { onStage: (s) => stages.push(s) })
    await page.waitForFunction(() => {
      const host = document.getElementById('ttokttak-saenggibu-panel-host')
      return Boolean(host?.shadowRoot?.querySelector('button[data-ttok-action="stop"]'))
    })
    await page.evaluate(() => {
      const host = document.getElementById('ttokttak-saenggibu-panel-host')
      host?.shadowRoot?.querySelector<HTMLButtonElement>('button.close')?.click()
    })
    const firstRes = await firstRun
    expect(firstRes.ok).toBe(false)
    expect(stages).toContain('cancelled')

    // × 취소 직후 driver.busy가 해제되어 즉시 재전송 가능해야 한다 (이미 입력된 줄은 그대로 유지하고 나머지 완료)
    const secondRun = await driver.send(pkg)
    expect(secondRun.ok).toBe(true)
    const rows = await page.evaluate(() => (window as any).__fakeNeisState.rows)
    expect(rows.map((r: { text: string }) => r.text)).toEqual([
      '닫기 회귀 테스트 1.',
      '닫기 회귀 테스트 2.',
      '닫기 회귀 테스트 3.',
      '닫기 회귀 테스트 4.',
    ])
  })

  it('0.13.9: 0x0 템플릿 행 무시·aria-label 셀 매칭·행 인덱스 없는 리드로우 표·기존 확장 패널 정리를 통과한다', async () => {
    const html = `<!doctype html><html lang="ko"><meta charset="utf-8"><body>
      <div id="grid-host"></div>
      <script>
        // 이전 확장 패널 공존 상황 모사
        const oldHost = document.createElement('div');
        oldHost.id = 'ttok-edufine-host';
        const oldShadow = oldHost.attachShadow({ mode: 'open' });
        const oldPanel = document.createElement('div');
        oldPanel.className = 'panel';
        oldPanel.setAttribute('aria-label', '똑딱작업실');
        oldShadow.appendChild(oldPanel);
        document.documentElement.appendChild(oldHost);

        function neisBytes(str) {
          let total = 0;
          for (const ch of String(str || '')) total += ch.charCodeAt(0) > 0x7f ? 3 : 1;
          return total;
        }
        const rowsData = [
          { name: '김하늘', text: '' },
          { name: '이바다', text: '' },
        ];
        let selectedIdx = -1;
        let nameClicks = 0;
        window.__redrawState = { rowsData, get nameClicks() { return nameClicks; } };

        const host = document.getElementById('grid-host');
        const grid = document.createElement('div');
        grid.className = 'cl-grid';
        grid.style.cssText = 'border:1px solid #cbd5e1;width:720px;';

        const header = document.createElement('div');
        header.className = 'cl-grid-header';
        header.style.cssText = 'display:grid;grid-template-columns:120px 480px 120px;';
        // aria-colindex 없이 헤더와 aria-label만 제공
        ['성명', '행동특성및종합의견', 'Byte'].forEach((label) => {
          const h = document.createElement('div');
          h.className = 'cl-grid-cell';
          h.textContent = label;
          header.appendChild(h);
        });
        grid.appendChild(header);

        const body = document.createElement('div');
        body.className = 'cl-grid-detail';
        grid.appendChild(body);
        host.appendChild(grid);

        function redraw(editingIdx) {
          body.innerHTML = '';
          // 1) 0x0 레이아웃 템플릿 행 (무시되어야 함)
          const tpl = document.createElement('div');
          tpl.className = 'cl-grid-row';
          tpl.style.cssText = 'width:0;height:0;overflow:hidden;';
          const tplCell = document.createElement('div');
          tplCell.setAttribute('role', 'gridcell');
          tplCell.textContent = '템플릿';
          tpl.appendChild(tplCell);
          body.appendChild(tpl);

          // 2) aria-hidden 행 (무시되어야 함)
          const hiddenWrap = document.createElement('div');
          hiddenWrap.setAttribute('aria-hidden', 'true');
          const hRow = document.createElement('div');
          hRow.className = 'cl-grid-row';
          hRow.style.cssText = 'display:grid;grid-template-columns:120px 480px 120px;min-height:44px;';
          const hc = document.createElement('div');
          hc.setAttribute('role', 'gridcell');
          hc.textContent = '숨김행';
          hRow.appendChild(hc);
          hiddenWrap.appendChild(hRow);
          body.appendChild(hiddenWrap);

          // 3) 실제 학생 행 (aria-rowindex / data-rowindex 의도적으로 미부여 → top: 오프셋 추적 검증)
          rowsData.forEach((item, idx) => {
            const row = document.createElement('div');
            row.className = 'cl-grid-row' + (selectedIdx === idx ? ' cl-selected' : '');
            row.style.cssText = 'display:grid;grid-template-columns:120px 480px 120px;min-height:44px;';

            const nameCell = document.createElement('div');
            nameCell.setAttribute('role', 'gridcell');
            nameCell.setAttribute('aria-label', (idx + 1) + '행 성명 ' + item.name);
            const nameSpan = document.createElement('span');
            nameSpan.style.display = 'inline-block';
            nameSpan.textContent = item.name;
            nameCell.appendChild(nameSpan);
            nameCell.addEventListener('click', () => {
              nameClicks++;
              selectedIdx = idx;
              // 성명 셀 클릭 시 행 DOM 전체 리드로우 발생 모사
              redraw(-1);
            });

            const textCell = document.createElement('div');
            textCell.setAttribute('role', 'gridcell');
            textCell.setAttribute('aria-label', (idx + 1) + '행 마지막 열 행동특성 및 종합의견');
            textCell.tabIndex = -1;

            const byteCell = document.createElement('div');
            byteCell.setAttribute('role', 'gridcell');
            byteCell.textContent = neisBytes(item.text) + ' Byte';

            if (editingIdx === idx) {
              let draft = item.text;
              const ta = document.createElement('textarea');
              ta.className = 'cl-text';
              ta.style.cssText = 'width:100%;height:36px;';
              ta.value = item.text;
              ta.addEventListener('input', () => { draft = ta.value; });
              ta.addEventListener('blur', () => {
                item.text = draft;
                // 커밋 직후에도 행 DOM 전체 리드로우 발생 → resolveCell() 검증
                redraw(-1);
              });
              textCell.appendChild(ta);
            } else {
              textCell.textContent = item.text;
              textCell.addEventListener('click', () => {
                selectedIdx = idx;
                redraw(idx);
              });
            }

            row.append(nameCell, textCell, byteCell);
            body.appendChild(row);
          });
        }
        redraw(-1);
      </script>
    </body></html>`

    const ctx = await makeContext({ 'https://ice.neis.go.kr/': html })
    const page = await ctx.newPage()
    await page.goto('https://ice.neis.go.kr/')
    const { driver } = makeDriver(ctx, makeTempDir())

    const res = await driver.send(
      buildRecordPackage({
        mode: 'behavior',
        title: '행발',
        students: [
          { name: '김하늘', text: '리드로우 환경 첫 번째 학생 기록.' },
          { name: '이바다', text: '리드로우 환경 두 번째 학생 기록.' },
        ],
      }),
    )
    expect(res, JSON.stringify({ res, diag: driver.getLastDiagnostic() })).toMatchObject({
      ok: true,
      written: 2,
      next: 2,
    })
    const result = await page.evaluate(() => ({
      rows: (window as any).__redrawState.rowsData,
      nameClicks: (window as any).__redrawState.nameClicks,
      oldPanelLeft: Boolean(document.getElementById('ttok-edufine-host')),
    }))
    expect(result.nameClicks).toBeGreaterThanOrEqual(2)
    expect(result.oldPanelLeft).toBe(false)
    expect(result.rows.map((r: { text: string }) => r.text)).toEqual([
      '리드로우 환경 첫 번째 학생 기록.',
      '리드로우 환경 두 번째 학생 기록.',
    ])
  })

  it('정렬 화살표가 헤더 글자 뒤에 붙어 있어도(행동특성및종합의견 ▲) 입력 칸을 정확히 찾는다', async () => {
    const html = `<!doctype html><html lang="ko"><meta charset="utf-8"><body>
      <div id="grid-host"></div>
      <script>${neisGridScript({
        nameHeader: '성명 ▼',
        heading: '행동특성및종합의견 ▲',
        rows: [{ name: '김하늘' }],
        initialSelected: 0,
      })}</script>
      <script>window.renderFakeGrid(document.getElementById('grid-host'));</script>
    </body></html>`

    const ctx = await makeContext({ 'https://ice.neis.go.kr/': html })
    const page = await ctx.newPage()
    await page.goto('https://ice.neis.go.kr/')
    const { driver } = makeDriver(ctx, makeTempDir())

    const res = await driver.send(
      buildRecordPackage({
        mode: 'behavior',
        title: '행발',
        students: [{ name: '김하늘', text: '뒤쪽 정렬 화살표 테스트.' }],
      }),
    )
    expect(res).toMatchObject({ ok: true, written: 1, next: 1 })
    const rows = await page.evaluate(() => (window as any).__fakeNeisState.rows)
    expect(rows[0].text).toBe('뒤쪽 정렬 화살표 테스트.')
  })

  it('나이스 진입 직후 교육청 SSO 인증 페이지를 잠시 거쳐 돌아와도 중단하지 않고 이어서 입력한다', async () => {
    const ssoHtml = `<!doctype html><html lang="ko"><meta charset="utf-8"><body>
      <p>교육청 통합인증 처리 중...</p>
      <script>setTimeout(() => { location.href = 'https://ice.neis.go.kr/ready'; }, 250);</script>
    </body></html>`
    const bounceHtml = `<!doctype html><html lang="ko"><meta charset="utf-8"><body>
      <script>location.replace('https://sso.ice.go.kr/auth');</script>
    </body></html>`
    const readyHtml = `<!doctype html><html lang="ko"><meta charset="utf-8"><body>
      <div id="grid-host"></div>
      <script>${neisGridScript({
        heading: '행동특성및종합의견',
        rows: [{ name: '김하늘' }],
        initialSelected: 0,
      })}</script>
      <script>window.renderFakeGrid(document.getElementById('grid-host'));</script>
    </body></html>`

    const ctx = await makeContext({
      'https://ice.neis.go.kr/ready': readyHtml,
      'https://ice.neis.go.kr/': bounceHtml,
      'https://sso.ice.go.kr/': ssoHtml,
    })
    const page = await ctx.newPage()
    await page.goto('https://ice.neis.go.kr/')
    const dir = makeTempDir()
    const store = new NeisSettingsStore(dir, { iterations: 1000 })
    store.setSettings({ office: 'ice' })
    const { driver } = makeDriver(ctx, dir, { store })

    const res = await driver.send(
      buildRecordPackage({
        mode: 'behavior',
        title: '행발',
        students: [{ name: '김하늘', text: 'SSO 리다이렉트 통과.' }],
      }),
    )
    expect(res).toMatchObject({ ok: true, written: 1, next: 1 })
    const rows = await page.evaluate(() => (window as any).__fakeNeisState.rows)
    expect(rows[0].text).toBe('SSO 리다이렉트 통과.')
  })
})
