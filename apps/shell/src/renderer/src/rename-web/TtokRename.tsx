import { useI18n } from '../locale'
import { privacyMessages } from './privacy-messages'
import { emptyPrivacy, inspectPrivacy } from './rename-privacy'
import { RenamePrivacy, PayloadPreview } from './RenamePrivacy'
import { useEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import { Back, ToastView, downloadBlob, useToast } from '../special-common'
import { FeatureVideoButton, renameVideo } from '../sign/sign-video'
import { RenameIcon } from './RenameIcon'
import { mappingCsv, nameKey, splitName } from './rename-core'
import { RenameAiError, askRenameAi, type AiExample } from './rename-ai'
import { ZIP_LIMIT_BYTES, buildZip, checkedItems, resultName, totalBytes } from './rename-save'
import { ZipOpenError, filesFromDrop, collectFiles } from './rename-zip'
import { messages as msg } from './rename-messages'
import {
  applyBatchAnswer,
  bindExamples,
  finalNames,
  markInterruptedBatches,
  prepare,
  type ExampleSlot,
  type Row,
} from './rename-review'

/** the most files one page takes in; past this the browser and the person both slow down */
const MAX_FILES = 1000
/** batches asked of the AI at the same time */
const PARALLEL = 4

/** fn over items, at most limit at once; stops starting new work when shouldStop returns true. */
async function inPool<T>(
  items: T[],
  limit: number,
  fn: (item: T, index: number) => Promise<void>,
  shouldStop?: () => boolean,
): Promise<void> {
  let next = 0
  let failed = false
  async function worker(): Promise<void> {
    while (!failed && !shouldStop?.() && next < items.length) {
      const index = next++
      try {
        await fn(items[index], index)
      } catch (err) {
        failed = true
        throw err
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
}

/** the most "this file → this name" examples the page takes (it starts with MIN_EXAMPLES) */
const EXAMPLE_SLOTS = 3

/** one screen at a time: teach the AI with examples, then look over the names and save */
type Step = 'teach' | 'review'

/** what the person typed, without the file's own extension if they typed it too */
function exampleStem(typed: string, ext: string): string {
  const t = typed.trim()
  if (ext && t.toLowerCase().endsWith(ext.toLowerCase())) return t.slice(0, -ext.length).trim()
  return t
}

const collator = new Intl.Collator('ko', { numeric: true, sensitivity: 'base' })

function sizeText(bytes: number): string {
  if (bytes < 1024 * 1024) return Math.max(1, Math.round(bytes / 1024)) + 'KB'
  if (bytes < 1024 * 1024 * 1024) return (bytes / 1024 / 1024).toFixed(1) + 'MB'
  return (bytes / 1024 / 1024 / 1024).toFixed(2) + 'GB'
}

/** the AI guesses the rule well from two model answers (one was not enough in tests) */
const MIN_EXAMPLES = 2

function emptySlots(): ExampleSlot[] {
  return Array.from({ length: MIN_EXAMPLES }, () => ({ rowId: null, to: '' }))
}

let nextId = 1

/** files stay in the browser: said the same way on the empty page and beside the request */
function PrivacyNote(): ReactElement {
  return (
    <div className="tr-privacy" data-testid="rename-privacy">
      <svg width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden="true">
        <path
          d="M10 2.5 4 4.8v4.6c0 3.7 2.5 6.6 6 8.1 3.5-1.5 6-4.4 6-8.1V4.8L10 2.5Z"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinejoin="round"
        />
        <path
          d="m7.4 10 1.9 1.9 3.4-3.6"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
      <div>
        <strong>{privacyMessages(useI18n().lang).title}</strong>
        <span>{msg.privacy}</span>
      </div>
    </div>
  )
}

export function TtokRename({
  onBack,
  backLabel,
}: {
  onBack: () => void
  backLabel: string
}): ReactElement {
  const { lang } = useI18n()
  const pm = privacyMessages(lang)
  const tutorial = renameVideo(lang)
  const [privacyMode, setPrivacyMode] = useState(false)
  const [privacy, setPrivacy] = useState(emptyPrivacy)
  const [draft, setDraft] = useState('')
  function revokeAllowDecisions() {
    setPrivacy((prev) => {
      let changed = false
      const decisions = new Map<string, 'hide' | 'allow'>()
      for (const [k, v] of prev.decisions) {
        if (v === 'hide') decisions.set(k, v)
        else changed = true
      }
      return changed ? { ...prev, decisions } : prev
    })
  }
  const [rows, setRows] = useState<Row[]>([])
  const [instruction, setInstruction] = useState('')
  const [slots, setSlots] = useState<ExampleSlot[]>(() => emptySlots())
  const [step, setStep] = useState<Step>('teach')
  const [busy, setBusy] = useState<null | 'ai' | 'save' | 'load'>(null)
  const [progress, setProgress] = useState('')
  const [error, setError] = useState('')
  const [summary, setSummary] = useState('')
  const [dropOver, setDropOver] = useState(false)
  const [toast, say] = useToast()
  const fileInput = useRef<HTMLInputElement>(null)
  const folderInput = useRef<HTMLInputElement>(null)
  const stopper = useRef<AbortController | null>(null)
  const runToken = useRef(0)
  const beforeList = useRef<HTMLUListElement>(null)
  const afterList = useRef<HTMLUListElement>(null)
  const syncing = useRef(false)
  /** the row under the pointer, lit on both sides */
  const [hover, setHover] = useState<string | null>(null)
  const [dirty, setDirty] = useState(false)
  const [reviewOnly, setReviewOnly] = useState(false)
  const [editing, setEditing] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState('')
  const [previewId, setPreviewId] = useState('')
  /** counts the runs, so the new names on the right fade in again each time */
  const [runNo, setRunNo] = useState(0)

  useEffect(
    () => () => {
      runToken.current++
      stopper.current?.abort()
    },
    [],
  )
  useEffect(() => {
    // the folder picker attribute is not in React's types
    folderInput.current?.setAttribute('webkitdirectory', '')
  }, [])

  const included = useMemo(() => rows.filter((row) => !row.excluded), [rows])

  /** each example slot with its file (the page's pick until the person chooses one) */
  const exampleRows = useMemo(() => bindExamples(slots, included), [slots, included])

  /** the filled examples, as the AI sees them: the current name → the name the person typed */
  const examples = useMemo(() => {
    const out: Array<AiExample & { id: string }> = []
    for (const { slot, row } of exampleRows) {
      if (!row) continue
      const to = exampleStem(slot.to, row.ext)
      if (!to || out.some((e) => e.id === row.id)) continue
      out.push({ id: row.id, from: row.stem, to })
    }
    return out
  }, [exampleRows])

  /** model answers the person has to give before the AI is asked: two (one when there is one file) */
  const needExamples = Math.min(MIN_EXAMPLES, included.length)
  const missingExamples = Math.max(0, needExamples - examples.length)
  const canAsk = included.length > 0 && missingExamples === 0

  function setSlot(index: number, patch: Partial<ExampleSlot>): void {
    revokeAllowDecisions()
    setDirty(step === 'review')
    setSlots((prev) => prev.map((slot, i) => (i === index ? { ...slot, ...patch } : slot)))
  }

  /** the final names of the included rows, made safe and told apart */
  const finals = useMemo(() => finalNames(included), [included])
  const hasResult = step === 'review'
  const hasWork = useMemo(
    () => hasResult || rows.some((r) => r.planned !== null || r.manual !== null),
    [hasResult, rows],
  )
  useEffect(() => {
    if (busy !== 'ai' && !hasWork) return
    const onLeave = (e: BeforeUnloadEvent) => {
      e.preventDefault()
      e.returnValue = ''
    }
    window.addEventListener('beforeunload', onLeave)
    return () => window.removeEventListener('beforeunload', onLeave)
  }, [busy, hasWork])
  const { reviewCount, failedCount, interruptedCount, adjustedCount } = useMemo(() => {
    let review = 0,
      failed = 0,
      interrupted = 0,
      adjusted = 0
    for (const f of finals.values()) {
      if (f.review) {
        review++
        if (f.reason === 'failed') failed++
        else if (f.reason === 'interrupted') interrupted++
      } else if (f.numbered || f.adjusted) {
        adjusted++
      }
    }
    return {
      reviewCount: review,
      failedCount: failed,
      interruptedCount: interrupted,
      adjustedCount: adjusted,
    }
  }, [finals])
  const changedCount = useMemo(
    () =>
      included.filter((row) => {
        const f = finals.get(row.id)
        return f && !f.review && f.name !== row.file.name
      }).length,
    [included, finals],
  )
  const manualCount = useMemo(() => included.filter((r) => r.manual !== null).length, [included])
  const includedBytes = useMemo(() => included.reduce((sum, r) => sum + r.file.size, 0), [included])
  const overZipLimit = included.length > 1 && includedBytes > ZIP_LIMIT_BYTES
  const rowNumbers = useMemo(() => new Map(rows.map((r, i) => [r.id, i + 1])), [rows])
  const filtered = reviewOnly && (reviewCount > 0 || !!editing)
  const search = nameKey(query.trim())
  const visible = useMemo(
    () =>
      rows.filter((row) => {
        if (row.id === editing) return true
        const final = finals.get(row.id)
        if (filtered && !final?.review) return false
        return (
          !search ||
          nameKey(row.file.name).includes(search) ||
          !!(final && (row.manual ?? row.planned) && nameKey(final.name).includes(search))
        )
      }),
    [rows, editing, finals, filtered, search],
  )
  const pending = useMemo(
    () => (hasResult ? visible.filter((r) => finals.get(r.id)?.review) : []),
    [hasResult, visible, finals],
  )
  const active = pending.find((row) => row.id === selected) ?? pending[0]
  const index = pending.indexOf(active)
  const activeIndex = visible.indexOf(active)
  useEffect(() => {
    if (!hasResult || editing) return
    for (const list of [beforeList.current, afterList.current]) {
      if (!list) continue
      const item = list.children[Math.max(0, activeIndex)]
      if (item)
        list.scrollTop += item.getBoundingClientRect().top - list.getBoundingClientRect().top - 8
    }
  }, [activeIndex, active?.id, filtered, search, hasResult, editing])
  function navigate(delta: number) {
    setSelected(pending[(index + delta + pending.length) % pending.length].id)
  }
  const canSave =
    hasResult && !dirty && !busy && included.length > 0 && finals.size === included.length

  /** files, folders' files and what is inside ZIPs (opened here in the browser) */
  async function addFiles(list: FileList | Promise<File[]>): Promise<void> {
    if (busy) return
    setBusy('load')
    try {
      const picked = list instanceof Promise ? await list : Array.from(list)
      const { files, skipped } = await collectFiles(picked, MAX_FILES - rows.length)
      const added = files
        .sort((a, b) => collator.compare(a.name, b.name))
        .map((file): Row => {
          const { stem, ext } = splitName(file.name)
          return {
            id: String(nextId++),
            file,
            stem,
            ext,
            planned: null,
            manual: null,
            excluded: false,
          }
        })
      revokeAllowDecisions()
      setRows((prev) => [...prev, ...added])
      setReviewOnly(false)
      setError('')
      if (skipped) say(msg.skipped + ': ' + skipped)
    } catch (err) {
      const message = (err instanceof ZipOpenError ? err.message + ' ' : '') + msg.importFailed
      setError(message)
      say(message, true)
    } finally {
      setBusy(null)
    }
  }

  function clearAll(): void {
    if (hasWork && !window.confirm(msg.clearConfirm)) return
    runToken.current++
    stopper.current?.abort()
    stopper.current = null
    setBusy(null)
    setProgress('')
    setPrivacyMode(false)
    setPrivacy(emptyPrivacy())
    setDraft('')
    setRows([])
    setSlots(emptySlots())
    setStep('teach')
    setSummary('')
    setError('')
    setDirty(false)
    setReviewOnly(false)
    setInstruction('')
    setQuery('')
    setSelected('')
    setPreviewId('')
  }

  function update(id: string, patch: Partial<Row>): void {
    if (patch.excluded !== undefined) revokeAllowDecisions()
    if (patch.excluded && hasResult && exampleIds.has(id)) setDirty(true)
    if (patch.excluded)
      setSlots((prev) => prev.map((slot) => (slot.rowId === id ? { rowId: null, to: '' } : slot)))
    setRows((prev) =>
      prev.map((row) => {
        if (row.id !== id) return row
        return { ...row, ...patch, locked: undefined }
      }),
    )
  }

  const protection = useMemo(
    () =>
      privacyMode
        ? inspectPrivacy(included, instruction, examples, privacy)
        : { selected: new Map<string, string>(), groups: [], direct: [], pending: 0 },
    [privacyMode, included, instruction, examples, privacy],
  )
  const work = useMemo(
    () =>
      canAsk
        ? prepare(included, instruction, examples, undefined, privacyMode ? protection : false)
        : null,
    [canAsk, included, instruction, examples, privacyMode, protection],
  )
  const ready = !!work && !work.blocked && (!privacyMode || !draft.trim())
  const retryRows = useMemo(
    () =>
      hasResult && !dirty && ready
        ? included.filter((row) => {
            const f = finals.get(row.id)
            return row.manual === null && !!f?.review && f.reason !== 'format'
          })
        : [],
    [hasResult, dirty, ready, included, finals],
  )
  const retryLabel = (
    failedCount > 0 || interruptedCount > 0 ? msg.resumeMany : msg.retryMany
  ).replace('{n}', String(retryRows.length))
  const previewRow = retryRows.find((r) => r.id === previewId)
  function retryWork(single?: Row) {
    return prepare(
      included,
      instruction,
      examples,
      new Set((single ? [single] : retryRows).map((r) => r.id)),
      privacyMode ? protection : false,
    )
  }
  async function runAi(request = work): Promise<void> {
    if (!ready || busy || !request?.payloads.length || (request.retry && dirty)) return
    const myRun = ++runToken.current
    const controller = new AbortController()
    stopper.current = controller
    setBusy('ai')
    setError('')
    const { payloads } = request
    let done = 0
    let failure = ''
    let consecutiveFailures = 0
    let paused = false
    let firstFreshCommit = !request.retry
    const settled = new Set<number>()
    try {
      await inPool(
        payloads,
        PARALLEL,
        async (payload, batchIndex) => {
          controller.signal.throwIfAborted()
          try {
            const plan = await askRenameAi(payload, controller.signal)
            if (runToken.current !== myRun || controller.signal.aborted) return
            consecutiveFailures = 0
            settled.add(batchIndex)
            const resetPending = firstFreshCommit
            firstFreshCommit = false
            setRows((prev) =>
              applyBatchAnswer(prev, request, batchIndex, plan, 'failed', resetPending),
            )
            if (payloads.length === 1) setSummary(plan.summary)
            else setSummary('')
            setDirty(false)
            if (!request.retry && resetPending) {
              setReviewOnly(false)
              setQuery('')
              setSelected('')
            }
            setStep('review')
          } catch (err) {
            if (controller.signal.aborted || runToken.current !== myRun) throw err
            failure = err instanceof RenameAiError ? err.message : msg.incomplete
            consecutiveFailures++
            if (consecutiveFailures >= 2) paused = true
            settled.add(batchIndex)
            const resetPending = firstFreshCommit
            firstFreshCommit = false
            setRows((prev) =>
              applyBatchAnswer(prev, request, batchIndex, null, 'failed', resetPending),
            )
            setDirty(false)
            if (!request.retry && resetPending) {
              setReviewOnly(false)
              setQuery('')
              setSelected('')
            }
            setStep('review')
          } finally {
            done++
            if (runToken.current === myRun && !controller.signal.aborted && payloads.length > 1)
              setProgress(done + ' / ' + payloads.length + '묶음')
          }
        },
        () => paused || controller.signal.aborted || runToken.current !== myRun,
      )
      if (runToken.current !== myRun || controller.signal.aborted) return
      if (paused) {
        const remaining = payloads.map((_, i) => i).filter((i) => !settled.has(i))
        if (remaining.length) {
          setRows((prev) => markInterruptedBatches(prev, request, remaining))
        }
      }
      setError(failure)
      setPreviewId('')
      setRunNo((n) => n + 1)
    } catch (err) {
      if (controller.signal.aborted || runToken.current !== myRun) return
      setError(err instanceof RenameAiError ? err.message : 'AI가 답하지 못했어요. 다시 해 주세요.')
    } finally {
      if (stopper.current === controller) {
        stopper.current = null
        setBusy(null)
        setProgress('')
      }
    }
  }

  function stop(): void {
    runToken.current++
    stopper.current?.abort()
    stopper.current = null
    setBusy(null)
    setProgress('')
  }

  async function save(csv = false): Promise<void> {
    if (!canSave) return
    setError('')
    try {
      const items = checkedItems(included, finals)
      if (csv) {
        const list = items.map(({ file, name }) => ({ from: file.name, to: name }))
        downloadBlob(
          new Blob([mappingCsv(list)], { type: 'text/csv;charset=utf-8' }),
          resultName() + '_목록.csv',
        )
        return
      }
      if (items.length === 1) {
        downloadBlob(items[0].file, items[0].name)
        return
      }
      const size = totalBytes(items)
      if (size > ZIP_LIMIT_BYTES) {
        setError(
          '파일이 모두 ' +
            sizeText(size) +
            '라서 한 ZIP으로 묶기엔 커요. [빼기]로 나눠서 500MB 아래씩 받아 주세요.',
        )
        return
      }
      setBusy('save')
      const blob = await buildZip(items, (percent) => setProgress(percent + '%'))
      downloadBlob(blob, resultName() + '.zip')
      say(items.length + '개를 ZIP으로 받았어요.')
    } catch {
      setError(msg.saveFailed)
    } finally {
      setBusy(null)
      setProgress('')
    }
  }

  const dropHandlers = {
    onDragOver: (e: React.DragEvent) => {
      if (!e.dataTransfer.types.includes('Files')) return
      e.preventDefault()
      setDropOver(true)
    },
    onDragLeave: (e: React.DragEvent) => {
      if (e.currentTarget === e.target) setDropOver(false)
    },
    onDrop: (e: React.DragEvent) => {
      e.preventDefault()
      setDropOver(false)
      if (busy) return
      // the folder entries have to be taken while the drop event lasts (filesFromDrop does)
      void addFiles(filesFromDrop(e.dataTransfer, MAX_FILES * 2))
    },
  }

  const exampleIds = useMemo(() => new Set(examples.map((e) => e.id)), [examples])
  const exampleTo = useMemo(() => new Map(examples.map((e) => [e.id, e.to])), [examples])
  const shownSlots = useMemo(
    () => exampleRows.map((entry, i) => ({ ...entry, i })).filter(({ row }) => row),
    [exampleRows],
  )

  const pickers = (
    <>
      <input
        ref={fileInput}
        type="file"
        multiple
        hidden
        onChange={(e) => {
          if (e.target.files) void addFiles(e.target.files)
          e.target.value = ''
        }}
      />
      <input
        ref={folderInput}
        type="file"
        multiple
        hidden
        onChange={(e) => {
          if (e.target.files) void addFiles(e.target.files)
          e.target.value = ''
        }}
      />
    </>
  )

  /** the before and after lists scroll together, so row n on the left is row n on the right */
  function syncScroll(from: HTMLUListElement | null, to: HTMLUListElement | null): void {
    if (!from || !to || syncing.current) return
    syncing.current = true
    to.scrollTop = from.scrollTop
    requestAnimationFrame(() => {
      syncing.current = false
    })
  }

  function rowHover(id: string | null): { onMouseEnter: () => void; onMouseLeave: () => void } {
    return { onMouseEnter: () => setHover(id), onMouseLeave: () => setHover(null) }
  }

  return (
    <div className={'tr-root' + (dropOver ? ' is-drop-over' : '')} {...dropHandlers}>
      <header className="tr-top">
        <Back onClick={onBack} label={backLabel} />
        <span className="tr-brand">
          <span className="tr-brand-icon">
            <RenameIcon size={15} />
          </span>
          똑딱파일명
        </span>
        <FeatureVideoButton video={tutorial} variant="highlight" label={tutorial.label} />
      </header>
      {pickers}

      {rows.length === 0 ? (
        <main className="tr-empty" data-testid="rename-step-files">
          <h1 className="tr-hero">
            파일 이름,
            <br />한 번에 맞춰 드릴게요
          </h1>
          <p className="tr-lead">
            원하는 모양을 AI에게 요청하고 2개만 직접 바꿔 보여 주면, 나머지는 AI가 판단해서 바꿔요.
          </p>
          <button
            type="button"
            className={'tr-drop' + (dropOver ? ' is-over' : '')}
            disabled={busy !== null}
            onClick={() => fileInput.current?.click()}
          >
            <span className="tr-drop-icon">
              {busy === 'load' ? <span className="sf-spinner" /> : <RenameIcon size={26} />}
            </span>
            <strong>{busy === 'load' ? '압축을 푸는 중이에요' : '파일 고르기'}</strong>
            <span>파일·폴더·ZIP을 여기로 끌어다 놓아도 돼요</span>
          </button>
          <div className="tr-pick-row">
            <button
              type="button"
              className="tr-chip"
              disabled={busy !== null}
              onClick={() => folderInput.current?.click()}
            >
              폴더째 넣기
            </button>
            <button
              type="button"
              className="tr-chip"
              disabled={busy !== null}
              onClick={() => fileInput.current?.click()}
            >
              ZIP 넣기
            </button>
          </div>
          <PrivacyNote />
        </main>
      ) : (
        <div className={'tr-board' + (hasResult ? ' is-review' : '')}>
          {/* 전: the names as they came in */}
          <section className="tr-col is-before" data-testid="rename-files">
            <div className="tr-col-head">
              <span className="tr-tag">전</span>
              <strong>지금 이름</strong>
              <span className="tr-count">
                {msg.original} {rows.length} · {msg.excluded} {rows.length - included.length}
              </span>
            </div>
            {hasResult && (
              <div className="tr-checks">
                <span>
                  {msg.target} {included.length} → {msg.result} {included.length - reviewCount}
                </span>
                <span>
                  {msg.manual} {manualCount} · {msg.adjusted} {adjustedCount}
                  {failedCount > 0 ? ` · ${msg.failedCount} ${failedCount}` : ''}
                  {interruptedCount > 0 ? ` · ${msg.interruptedCount} ${interruptedCount}` : ''}
                </span>
              </div>
            )}
            <ul
              className="tr-rows"
              ref={beforeList}
              onScroll={() => syncScroll(beforeList.current, afterList.current)}
            >
              {visible.map((row) => (
                <li
                  key={row.id}
                  {...rowHover(row.id)}
                  className={
                    'tr-row' +
                    (hasResult && active === row ? ' is-current' : '') +
                    (finals.get(row.id)?.review ? ' needs-review' : '') +
                    (row.excluded ? ' is-excluded' : '') +
                    (hover === row.id ? ' is-hover' : '')
                  }
                >
                  <span className="tr-no">{rowNumbers.get(row.id)}</span>
                  <span className="tr-name" title={row.file.name}>
                    {row.file.name}
                  </span>
                  {exampleIds.has(row.id) && <span className="tr-badge">답안</span>}
                  <button
                    type="button"
                    className="tr-row-x"
                    disabled={busy !== null}
                    aria-label={row.file.name + (row.excluded ? ' 다시 넣기' : ' 빼기')}
                    onClick={() => update(row.id, { excluded: !row.excluded })}
                  >
                    {row.excluded ? '넣기' : '빼기'}
                  </button>
                </li>
              ))}
            </ul>
            {overZipLimit && (
              <p className="tr-size-warn" role="status">
                {msg.sizeOver.replace('{size}', sizeText(includedBytes))}
              </p>
            )}
            <div className="tr-col-foot">
              <button
                type="button"
                className="tr-chip"
                disabled={busy !== null}
                onClick={() => fileInput.current?.click()}
              >
                + 파일·ZIP
              </button>
              <button
                type="button"
                className="tr-chip"
                disabled={busy !== null}
                onClick={() => folderInput.current?.click()}
              >
                + 폴더
              </button>
              {busy === 'load' && (
                <span className="tr-foot-busy">
                  <span className="sf-spinner" /> 압축 푸는 중
                </span>
              )}
              <button
                type="button"
                className="tr-text-btn"
                disabled={busy !== null}
                onClick={clearAll}
              >
                비우기
              </button>
            </div>
          </section>

          {/* 가운데: what to ask the AI */}
          <section
            className={'tr-col is-ask' + (busy === 'ai' ? ' is-working' : '')}
            data-testid="rename-step-teach"
          >
            <div className="tr-ask-body">
              <p className="tr-eyebrow">AI에게 요청하기</p>
              <h1 className="tr-title">어떻게 바꿀까요?</h1>
              <p className="tr-lead">
                원하는 모양을 말하고 예시 답안 {needExamples}개를 적으면, AI가 판단해서 나머지
                이름을 바꿔요.
              </p>

              <label className="tr-section is-request">
                <span className="tr-section-head">
                  <span className="tr-step">1</span>
                  AI에게 요청 <em>선택</em>
                </span>
                <textarea
                  className="tr-field"
                  data-testid="rename-request"
                  rows={3}
                  maxLength={1000}
                  value={instruction}
                  placeholder={
                    '예: 학교명_이름_연수이수증 모양으로 바꿔 줘\n학교 이름이 없으면 맨 앞을 확인필요로 해 줘'
                  }
                  aria-label="AI에게 요청"
                  disabled={busy !== null}
                  onChange={(e) => {
                    revokeAllowDecisions()
                    setInstruction(e.target.value)
                    setDirty(hasResult)
                  }}
                />
                <span className="tr-hint">
                  비워 두면 AI가 예시 답안과 파일 이름을 보고 알맞은 규칙을 정해요.
                </span>
              </label>

              <div className="tr-section is-answers">
                <div className="tr-section-head">
                  <span className="tr-step">2</span>
                  예시 답안{' '}
                  <em className={missingExamples === 0 ? 'is-done' : 'is-need'}>
                    {missingExamples === 0
                      ? needExamples + '개 다 적었어요'
                      : '필수 ' + needExamples + '개'}
                  </em>
                </div>
                <span className="tr-hint">
                  파일 {needExamples > 1 ? needExamples + '개를' : '하나를'} 직접 바꿔 보여 주면
                  AI가 훨씬 정확해져요.
                </span>
                <div className="tr-answers" data-testid="rename-examples">
                  {shownSlots.map(({ slot, row, i }) => {
                    const filled = !!row && exampleStem(slot.to, row.ext) !== ''
                    return (
                      <div className={'tr-answer' + (filled ? ' is-filled' : '')} key={i}>
                        <label className="tr-answer-label">
                          <span className="tr-answer-no">{i + 1}</span>
                          <span className="tr-answer-cap">지금</span>
                          <select
                            aria-label={'답안 ' + (i + 1) + '의 원래 파일'}
                            value={row?.id ?? ''}
                            disabled={busy !== null}
                            onChange={(e) => setSlot(i, { rowId: e.target.value, to: '' })}
                          >
                            {included.map((r) => (
                              <option
                                key={r.id}
                                value={r.id}
                                disabled={exampleRows.some(
                                  (other, j) => j !== i && other.row?.id === r.id,
                                )}
                              >
                                {r.file.name}
                              </option>
                            ))}
                          </select>
                        </label>
                        <div className="tr-answer-to">
                          <span className="tr-answer-cap">바꿀 이름</span>
                          <input
                            value={slot.to}
                            maxLength={200}
                            aria-label={'답안 ' + (i + 1) + '의 바꿀 이름'}
                            placeholder={
                              i === 0 ? '예: 가나초_홍길동_연수이수증' : '이렇게 바꿀래요'
                            }
                            disabled={busy !== null}
                            onChange={(e) =>
                              setSlot(i, { to: e.target.value, rowId: row?.id ?? null })
                            }
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' && canAsk) void runAi()
                            }}
                          />
                          <span className="tr-ext">{row?.ext}</span>
                        </div>
                      </div>
                    )
                  })}
                </div>
                {slots.length < EXAMPLE_SLOTS &&
                  included.length > slots.length &&
                  busy === null && (
                    <button
                      type="button"
                      className="tr-text-btn tr-add"
                      onClick={() => setSlots((prev) => [...prev, { rowId: null, to: '' }])}
                    >
                      + 답안 하나 더
                    </button>
                  )}
              </div>

              <RenamePrivacy
                enabled={privacyMode}
                onToggle={(next) => {
                  setPrivacyMode(next)
                  if (!next) setDraft('')
                }}
                report={protection}
                options={privacy}
                change={setPrivacy}
                rows={included}
                examples={examples}
                busy={!!busy}
                invalid={!!work?.invalid}
                problem={work?.problem}
                schoolRule={work?.schoolRule}
                maskedMismatch={!!work?.maskedMismatch}
                schoolMismatch={!!work?.schoolMismatch}
                mismatchValues={work?.mismatchValues}
                draft={draft}
                setDraft={setDraft}
                instruction={instruction}
              />
              {ready && work && (
                <details className="tr-payload tr-send-preview">
                  <summary>
                    {pm.preview} · {pm.files.replace('{n}', String(included.length))} ·{' '}
                    {pm.batches.replace('{n}', String(work.payloads.length))} ·{' '}
                    {pm.examples.replace('{n}', String(examples.length))}
                  </summary>
                  <PayloadPreview work={work} rows={included} />
                </details>
              )}
              {!!retryRows.length && (
                <details className="tr-payload tr-retry-preview">
                  <summary>{msg.retryPreview}</summary>
                  <p className="tr-caption">{pm.retry}</p>
                  <select
                    aria-label={msg.targets}
                    value={previewRow?.id ?? ''}
                    onChange={(e) => setPreviewId(e.target.value)}
                  >
                    <option value="">{retryLabel}</option>
                    {retryRows.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.file.name}
                      </option>
                    ))}
                  </select>
                  <PayloadPreview work={retryWork(previewRow)} rows={included} />
                </details>
              )}
            </div>

            <div className="tr-ask-foot">
              {dirty && !busy ? (
                <p className="tr-msg is-blue">{msg.stale}</p>
              ) : error ? (
                <p className="tr-msg is-error" role="alert">
                  {error}
                </p>
              ) : missingExamples > 0 && busy === null ? (
                <p className="tr-msg is-need" data-testid="rename-need-examples">
                  예시 답안을 {missingExamples}개 더 적어 주세요
                </p>
              ) : privacyMode && draft.trim() && busy === null ? (
                <p className="tr-msg is-need" role="status">
                  {pm.draftPending}
                </p>
              ) : privacyMode && work?.maskedMismatch && busy === null ? (
                <p className="tr-msg is-error" role="alert">
                  {pm.maskedMismatch}
                </p>
              ) : privacyMode && protection.pending > 0 && busy === null ? (
                <p className="tr-msg is-need" role="status">
                  {pm.pending.replace('{n}', String(protection.pending))}
                </p>
              ) : hasResult && reviewCount > 0 && !busy ? (
                <p className="tr-msg is-need">{msg.incomplete}</p>
              ) : hasResult && busy === null ? (
                <div className="tr-result" data-testid="rename-summary">
                  <span>AI가 정한 규칙</span>
                  <p>{summary || '오른쪽에서 결과를 확인하세요.'}</p>
                </div>
              ) : null}
              {busy === 'ai' ? (
                <button type="button" className="tr-btn is-busy" onClick={stop}>
                  <span className="sf-spinner" />
                  AI가 이름을 바꾸는 중{progress ? ' ' + progress : ''} · 멈추기
                </button>
              ) : (
                <button
                  type="button"
                  className={'tr-btn' + (hasResult && !dirty ? ' is-soft' : '')}
                  disabled={!ready || busy !== null}
                  onClick={() => void runAi()}
                >
                  {hasResult ? msg.retryAll : 'AI로 이름 바꾸기'}
                </button>
              )}
              {!!retryRows.length && busy !== 'ai' && (
                <button
                  type="button"
                  disabled={!!busy}
                  className="tr-btn tr-retry-many"
                  onClick={() => void runAi(retryWork())}
                >
                  {retryLabel}
                </button>
              )}
              <p className="tr-caption" data-testid="rename-privacy">
                <strong>파일 {included.length}개</strong> · {msg.privacy}
              </p>
            </div>
          </section>

          {/* 후: the names they will get */}
          <section
            className={
              'tr-col is-after' +
              (hasResult ? ' has-result' : '') +
              (busy === 'ai' ? ' is-busy-ai' : '')
            }
            data-testid="rename-step-review"
          >
            <div className="tr-col-head">
              <span className="tr-tag is-blue">후</span>
              <strong>바뀔 이름</strong>
              <span className="tr-count">
                {hasResult
                  ? `${msg.changed} ${changedCount} · ${msg.unchanged} ${included.length - reviewCount - changedCount}`
                  : 'AI가 바꾸면 채워져요'}
              </span>
            </div>
            {hasResult && (
              <div className="tr-checks tr-tools">
                <input
                  type="search"
                  className="tr-search"
                  aria-label={msg.search}
                  placeholder={msg.search}
                  value={query}
                  onChange={(e) => {
                    setQuery(e.target.value)
                    setSelected('')
                  }}
                />
                <div>
                  <strong className={reviewCount ? 'tr-warning' : ''}>
                    {msg.review} {reviewCount}
                  </strong>
                  <button
                    type="button"
                    className="tr-text-btn tr-filter"
                    aria-pressed={filtered}
                    disabled={!reviewCount && !filtered}
                    onClick={() => setReviewOnly(!filtered)}
                  >
                    {filtered ? msg.all : msg.filter}
                  </button>
                  <button
                    type="button"
                    className="tr-text-btn tr-prev"
                    disabled={pending.length < 2}
                    onClick={() => navigate(-1)}
                  >
                    {msg.previous}
                  </button>
                  <span className="tr-location" role="status">
                    {index + 1} / {pending.length}
                  </span>
                  <button
                    type="button"
                    className="tr-text-btn tr-next"
                    disabled={pending.length < 2}
                    onClick={() => navigate(1)}
                  >
                    {msg.next}
                  </button>
                </div>
              </div>
            )}
            {!visible.length && <p className="tr-msg">{msg.noMatch}</p>}
            <ul
              className="tr-rows"
              ref={afterList}
              onScroll={() => syncScroll(afterList.current, beforeList.current)}
            >
              {visible.map((row) => {
                const final = finals.get(row.id)
                const shown = row.manual ?? row.planned
                const typed = exampleTo.get(row.id)
                if (row.excluded)
                  return (
                    <li key={row.id} {...rowHover(row.id)} className="tr-row is-excluded">
                      <span className="tr-name">빼 둔 파일이에요</span>
                    </li>
                  )
                if (!hasResult || !final) {
                  return (
                    <li
                      key={row.id}
                      {...rowHover(row.id)}
                      className={'tr-row' + (hover === row.id ? ' is-hover' : '')}
                    >
                      {typed ? (
                        <span className="tr-name is-new">
                          {typed}
                          <span className="tr-ext">{row.ext}</span>
                        </span>
                      ) : (
                        <span className="tr-wait" />
                      )}
                    </li>
                  )
                }
                const changed = final && final.name !== row.file.name
                return (
                  <li
                    key={row.id + '-' + runNo}
                    {...rowHover(row.id)}
                    className={
                      'tr-row is-filled' +
                      (active === row ? ' is-current' : '') +
                      (final.review ? ' needs-review' : '') +
                      (changed ? ' is-changed' : '') +
                      (hover === row.id ? ' is-hover' : '')
                    }
                  >
                    <span className="tr-source" title={row.file.name}>
                      {row.file.name}
                    </span>
                    <div className="tr-edit">
                      <input
                        value={shown ?? ''}
                        placeholder={msg.review}
                        onFocus={() => setEditing(row.id)}
                        onBlur={() => {
                          setEditing(null)
                          if (!reviewCount) setReviewOnly(false)
                        }}
                        aria-invalid={final.review}
                        aria-label={row.file.name + '의 바뀔 이름'}
                        title={
                          final.reason
                            ? final.reason === 'restore'
                              ? pm.restore
                              : msg[final.reason]
                            : final.name
                        }
                        disabled={busy !== null}
                        onChange={(e) => update(row.id, { manual: e.target.value })}
                      />
                      <span className="tr-ext">{row.ext}</span>
                    </div>
                    {final.reason && (
                      <span className="tr-warning tr-warning-row">
                        {final.reason === 'restore' ? pm.restore : msg[final.reason]}
                      </span>
                    )}
                    <div className="tr-actual">
                      {final.review ? (
                        <>
                          {row.manual === null && (
                            <button
                              className="tr-text-btn tr-retry-one"
                              type="button"
                              disabled={!!busy || dirty || !ready}
                              onClick={() => void runAi(retryWork(row))}
                            >
                              {msg.retryOne}
                            </button>
                          )}
                          {final.reason === 'format' && row.planned && (
                            <button
                              className="tr-text-btn"
                              type="button"
                              disabled={!!busy}
                              onClick={() => update(row.id, { manual: row.planned })}
                            >
                              {msg.accept}
                            </button>
                          )}
                          <button
                            type="button"
                            className="tr-text-btn tr-keep"
                            disabled={!!busy}
                            onClick={() => update(row.id, { manual: row.stem })}
                          >
                            {msg.keep}
                          </button>
                          <span className="tr-name" title={final.name}>
                            {msg.savedAs}: {final.name}
                          </span>
                        </>
                      ) : (
                        <>
                          {row.manual !== null && <span className="tr-badge">{msg.manual}</span>}
                          {final.adjusted && (
                            <span className="tr-badge is-warn">{msg.adjusted}</span>
                          )}
                          {final.numbered && (
                            <span className="tr-badge is-warn">{msg.numbered}</span>
                          )}
                          <span className="tr-name" title={final.name}>
                            {msg.savedAs}: {final.name}
                          </span>
                        </>
                      )}
                    </div>
                  </li>
                )
              })}
            </ul>
            {hasResult && <p className="tr-save-notice">{pm.save}</p>}
            <div className="tr-col-foot">
              {hasResult && (
                <button
                  type="button"
                  className="tr-text-btn tr-csv"
                  disabled={!canSave}
                  onClick={() => void save(true)}
                >
                  {msg.csv}
                </button>
              )}
              <button
                type="button"
                className="tr-btn is-small"
                disabled={!canSave}
                onClick={() => void save()}
              >
                {busy === 'save' ? (
                  <>
                    <span className="sf-spinner" />
                    만드는 중 {progress}
                  </>
                ) : included.length === 1 ? (
                  '내려받기'
                ) : (
                  included.length + '개 ZIP으로 받기'
                )}
              </button>
            </div>
          </section>
        </div>
      )}
      <ToastView toast={toast} />
    </div>
  )
}
