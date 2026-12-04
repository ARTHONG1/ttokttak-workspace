/**
 * Runs inside every https://*.go.kr page (MAIN world). Nothing shows on the page until the
 * teacher presses a send button in the extension's popup. Then, in the frame where that
 * task's site runs (K-에듀파인, the NEIS student grid), the task takes the work the
 * extension holds, fills the open screen and shows how it went in a small panel. No task
 * ever saves, approves or submits anything on the site.
 */
import type { Feature, FeatureContext, SiteId } from '../core/feature'
import { edufinePumui } from '../features/edufine-pumui/index'
import { neisRecord } from '../features/neis-record/index'
import { FAKE_NEIS_MARK, isNeisHost } from '../sites/neis/grid'
import { localNexacro } from './edufine'
import { PAGE_TAG } from './messages'
import { call } from './page-channel'
import { h, mountPanel, type Panel } from './page-ui'
import { troubleTools } from './trouble'

/** the page part of each task, by id (their names are in core/registry.ts) */
const MODULES: Readonly<Record<string, Feature>> = {
  [edufinePumui.id]: edufinePumui,
  [neisRecord.id]: neisRecord,
}

/**
 * How each site is recognised in a go.kr frame, looked at again on every send: K-에듀파인 in
 * the frame that runs its app, NEIS in the frame that shows the student grid.
 */
const SITES: readonly { id: SiteId; here(): boolean }[] = [
  { id: 'edufine', here: () => !!localNexacro() },
  {
    id: 'neis',
    here: () =>
      (isNeisHost(location.hostname) && Boolean(document.querySelector('.cl-grid-row'))) ||
      (__DEV__ && document.documentElement.hasAttribute(FAKE_NEIS_MARK)),
  },
]

type Win = Window & { __ttokEdufineLoaded?: boolean }
const win = window as Win

const log: string[] = []
const step = (s: string): void => {
  log.push(new Date().toISOString().slice(11, 19) + ' ' + s)
  if (log.length > 300) log.shift()
}

/** how long a go.kr page is watched for a site to remember (K-에듀파인 starts after login) */
const WATCH_MS = 30 * 60_000
const WATCH_EVERY_MS = 1_000

let panel: Panel | null = null

function contextFor(p: Panel): FeatureContext {
  return { panel: p, step, trouble: () => troubleTools({ panel: p, log, step }) }
}

/**
 * A send from the popup: only the frame where the task's site runs answers (ack); it then
 * takes the work, which the background gives once, to the tab the popup named.
 */
async function run(feature: string, ack: string): Promise<void> {
  const task = MODULES[feature]
  if (!task || SITES.find((s) => s.here())?.id !== task.site) return
  window.postMessage({ [PAGE_TAG]: 'ack', id: ack }, location.origin)
  const work = (await call('run:take', { feature })) as { ok?: boolean; text?: string }
  if (!work.ok || !work.text) return
  panel ??= mountPanel()
  panel.setLabel('똑딱작업실 · ' + task.title)
  step('보내기 ' + feature)
  await task.run(contextFor(panel), work.text)
}

const TONES = ['note', 'warn', 'done']

/** how the way to a NEIS screen goes, in the panel (the background sends it to the top frame) */
function showStatus(text: string, tone: unknown, stoppable: boolean): void {
  panel ??= mountPanel()
  panel.setLabel('똑딱작업실 · 나이스')
  panel.show(
    h('div', { class: TONES.includes(String(tone)) ? String(tone) : 'note' }, text),
    stoppable
      ? h(
          'div',
          { class: 'row' },
          h(
            'button',
            {
              class: 'btn',
              type: 'button',
              onclick: () => {
                void call('journey:stop')
                panel?.show(h('div', { class: 'note' }, '이동을 멈췄어요.'))
              },
            },
            '멈추기',
          ),
        )
      : null,
  )
}

function start(): void {
  if (win.__ttokEdufineLoaded) return
  win.__ttokEdufineLoaded = true
  window.addEventListener('message', (e) => {
    const d = e.data
    if (e.source !== window || !d || d[PAGE_TAG] !== 'cmd') return
    if (d.type === 'status' && typeof d.text === 'string' && window.top === window)
      showStatus(d.text, d.tone, d.stoppable === true)
    if (d.type !== 'run') return
    if (typeof d.feature === 'string' && typeof d.id === 'string') void run(d.feature, d.id)
  })
  // remember where each site runs, so the desktop app's /go page can bring it forward
  const began = Date.now()
  const watch = (): void => {
    const site = SITES.find((s) => s.here())
    if (site) {
      step('시작 ' + __VERSION__ + ' ' + site.id)
      void call('site:seen', { site: site.id })
      return
    }
    if (Date.now() - began < WATCH_MS) setTimeout(watch, WATCH_EVERY_MS)
  }
  watch()
}

start()
