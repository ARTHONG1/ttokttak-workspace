import { useEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import { Back, ToastView, downloadBlob, useToast } from '../special-common'
import { RenameIcon } from './RenameIcon'
import {
  applyOps,
  isJunkFile,
  newMaskTable,
  resolveDuplicates,
  sanitizeStem,
  splitName,
  unmaskStem,
  type AiPlan,
} from './rename-core'
import { BATCH, RenameAiError, aiPayload, askRenameAi, type AiExample } from './rename-ai'
import { ZIP_LIMIT_BYTES, buildZip, resultName, totalBytes } from './rename-save'
import { ZipOpenError, filesFromDrop, filesFromZip, isZipFile } from './rename-zip'

/** the most files one page takes in; past this the browser and the person both slow down */
const MAX_FILES = 1000
/** batches asked of the AI at the same time */
const PARALLEL = 4

/** fn over items, at most limit at once; the results keep the items' order. The first error
 *  stops new work and is thrown. */
async function inPool<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length)
  let next = 0
  let failed = false
  async function worker(): Promise<void> {
    while (!failed && next < items.length) {
      const index = next++
      try {
        out[index] = await fn(items[index])
      } catch (err) {
        failed = true
        throw err
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
  return out
}

interface Row {
  id: string
  file: File
  stem: string
  ext: string
  /** what the AI or a rule made, or null for the original */
  planned: string | null
  /** what the person typed in the list, which wins over planned */
  manual: string | null
  excluded: boolean
}

/** the most "this file → this name" examples the page takes (it starts with MIN_EXAMPLES) */
const EXAMPLE_SLOTS = 3

/** one screen at a time: teach the AI with examples, then look over the names and save */
type Step = 'teach' | 'review'

interface ExampleSlot {
  /** the file this example is about; null = the page's pick */
  rowId: string | null
  /** the name the person wants for it, without the extension */
  to: string
}

/** files spread over the list (first, middle, last), so the examples show some variety */
function defaultPicks(ids: string[]): string[] {
  const n = ids.length
  const at = [0, Math.floor(n / 2), n - 1, 1, n - 2].filter((i) => i >= 0 && i < n)
  return [...new Set(at.map((i) => ids[i]))].slice(0, EXAMPLE_SLOTS)
}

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

/** with examples, the AI starts from the original names, the same ones the examples start from */
function sendOriginals(exampleCount: number): boolean {
  return exampleCount > 0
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
        <strong>AI는 문서 이름만 읽어요</strong>
        <span>파일은 열지도, 서버로 보내지도 않아요. 오로지 문서 이름만 보내요.</span>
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
  const beforeList = useRef<HTMLUListElement>(null)
  const afterList = useRef<HTMLUListElement>(null)
  const syncing = useRef(false)
  /** the row under the pointer, lit on both sides */
  const [hover, setHover] = useState<string | null>(null)
  /** what the last AI run was asked with, to tell when the request changed since */
  const [askedKey, setAskedKey] = useState('')
  /** counts the runs, so the new names on the right fade in again each time */
  const [runNo, setRunNo] = useState(0)

  useEffect(() => () => stopper.current?.abort(), [])
  useEffect(() => {
    // the folder picker attribute is not in React's types
    folderInput.current?.setAttribute('webkitdirectory', '')
  }, [])

  const included = useMemo(() => rows.filter((row) => !row.excluded), [rows])

  /** each example slot with its file (the page's pick until the person chooses one) */
  const exampleRows = useMemo(() => {
    const picks = defaultPicks(included.map((row) => row.id))
    return slots.map((slot, i) => {
      const chosen = slot.rowId ? included.find((row) => row.id === slot.rowId) : undefined
      const row = chosen ?? included.find((r) => r.id === picks[i])
      return { slot, row }
    })
  }, [slots, included])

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
  const askKey = JSON.stringify([examples, instruction, included.map((row) => row.id)])

  function setSlot(index: number, patch: Partial<ExampleSlot>): void {
    setSlots((prev) => prev.map((slot, i) => (i === index ? { ...slot, ...patch } : slot)))
  }

  /** the final names of the included rows, made safe and told apart */
  const finals = useMemo(() => {
    const wanted = included.map(
      (row) => sanitizeStem(row.manual ?? row.planned ?? row.stem) + row.ext,
    )
    const { names, renamed } = resolveDuplicates(wanted)
    const byId = new Map<string, { name: string; numbered: boolean }>()
    included.forEach((row, i) => byId.set(row.id, { name: names[i], numbered: renamed[i] }))
    return byId
  }, [included])

  const changedCount = included.filter((row) => finals.get(row.id)?.name !== row.file.name).length

  /** files, folders' files and what is inside ZIPs (opened here in the browser) */
  async function addFiles(list: FileList | File[]): Promise<void> {
    const picked = Array.from(list)
    const plain = picked.filter((file) => !isZipFile(file))
    const zips = picked.filter(isZipFile)
    if (zips.length > 0) {
      setBusy('load')
      try {
        for (const zip of zips) {
          try {
            plain.push(...(await filesFromZip(zip)))
          } catch (err) {
            say(err instanceof ZipOpenError ? err.message : zip.name + '을 풀지 못했어요.', true)
          }
        }
      } finally {
        setBusy(null)
      }
    }
    addRows(plain)
  }

  function addRows(list: File[]): void {
    const incoming = list.filter((file) => !isJunkFile(file.name))
    if (incoming.length === 0) return
    setRows((prev) => {
      const room = MAX_FILES - prev.length
      if (room <= 0) {
        say('한 번에 ' + MAX_FILES + '개까지 정리할 수 있어요.', true)
        return prev
      }
      if (incoming.length > room) say('한 번에 ' + MAX_FILES + '개까지만 넣었어요.', true)
      const added = incoming
        .slice(0, room)
        .sort((a, b) => collator.compare(a.name, b.name))
        .map((file): Row => {
          const { stem, ext } = splitName(file.name.normalize('NFC'))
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
      return [...prev, ...added]
    })
    setError('')
  }

  function clearAll(): void {
    stopper.current?.abort()
    setRows([])
    setSlots(emptySlots())
    setStep('teach')
    setSummary('')
    setError('')
    setAskedKey('')
  }

  function update(id: string, patch: Partial<Row>): void {
    setRows((prev) => prev.map((row) => (row.id === id ? { ...row, ...patch } : row)))
  }

  /** the names the AI sees: the current name of each included row, before any typed change.
   *  With examples the AI starts from the original names, the same ones the examples start from. */
  function sentStem(row: Row): string {
    return sendOriginals(examples.length) ? row.stem : (row.planned ?? row.stem)
  }

  function batches(): Array<Array<{ id: string; stem: string }>> {
    const names = included.map((row) => ({ id: row.id, stem: sentStem(row) }))
    const out: Array<Array<{ id: string; stem: string }>> = []
    for (let i = 0; i < names.length; i += BATCH) out.push(names.slice(i, i + BATCH))
    return out
  }

  const previewPayload = useMemo(() => {
    if (!canAsk) return ''
    const first = included.slice(0, BATCH).map((row) => ({
      id: row.id,
      stem: sendOriginals(examples.length) ? row.stem : (row.planned ?? row.stem),
    }))
    return JSON.stringify(aiPayload(instruction, first, newMaskTable(), examples), null, 2)
  }, [canAsk, instruction, included, examples])

  async function runAi(): Promise<void> {
    if (busy || !canAsk) return
    const controller = new AbortController()
    stopper.current = controller
    setBusy('ai')
    setError('')
    const asked = askKey
    const table = newMaskTable()
    const parts = batches()
    const results = new Map<string, string>()
    let firstPlan: AiPlan | null = null
    try {
      // the payloads are made (and masked) up front, in order; up to PARALLEL batches are asked
      // at once, and the answers are used in batch order below, as before
      const payloads = parts.map((part) => aiPayload(instruction, part, table, examples))
      let done = 0
      if (parts.length > 1) setProgress('0 / ' + parts.length + '묶음')
      const plans = await inPool(payloads, PARALLEL, async (payload) => {
        const plan = await askRenameAi(payload, controller.signal)
        done++
        if (parts.length > 1) setProgress(done + ' / ' + parts.length + '묶음')
        return plan
      })
      for (let i = 0; i < parts.length; i++) {
        const plan = plans[i]
        firstPlan ??= plan
        if (plan.mode === 'plan') {
          // one rule for every name: no need to ask about the other batches
          const all = parts.flat()
          all.forEach((item, index) =>
            results.set(item.id, applyOps(item.stem, plan.operations, index)),
          )
          break
        }
        for (const item of plan.items) {
          if (parts[i].some((p) => p.id === item.id))
            results.set(item.id, unmaskStem(item.stem, table))
        }
      }
      if (controller.signal.aborted) return
      // without a request, the files the person wrote an example for get exactly that name; with
      // one, the request comes first (the server's prompt says so), so the AI's name stands
      const requestFirst = instruction.trim() !== ''
      let offExample = 0
      for (const example of examples) {
        const made = results.get(example.id)
        if (made !== undefined && sanitizeStem(made) !== sanitizeStem(example.to)) offExample++
        if (!requestFirst || made === undefined) results.set(example.id, example.to)
      }
      setRows((prev) =>
        prev.map((row) =>
          results.has(row.id) ? { ...row, planned: results.get(row.id)!, manual: null } : row,
        ),
      )
      const missing = included.length - results.size
      setSummary(
        (firstPlan?.summary || 'AI가 새 이름을 만들었어요.') +
          (missing > 0 ? ' (' + missing + '개는 AI가 답하지 않아 그대로 두었어요)' : '') +
          (offExample > 0
            ? requestFirst
              ? ' 요청을 먼저 따라서 예시 답안과 다른 이름도 있어요.'
              : ' 예시와 다르게 나온 것이 있었어요. 한번 훑어 봐 주세요.'
            : ''),
      )
      setAskedKey(asked)
      setRunNo((n) => n + 1)
      setStep('review')
    } catch (err) {
      if (controller.signal.aborted) return
      setError(err instanceof RenameAiError ? err.message : 'AI가 답하지 못했어요. 다시 해 주세요.')
    } finally {
      if (stopper.current === controller) stopper.current = null
      setBusy(null)
      setProgress('')
    }
  }

  function stop(): void {
    stopper.current?.abort()
    stopper.current = null
    setBusy(null)
    setProgress('')
  }

  function saveItems() {
    const items = included.map((row) => ({ file: row.file, name: finals.get(row.id)!.name }))
    const list = included.map((row) => ({ from: row.file.name, to: finals.get(row.id)!.name }))
    return { items, list }
  }

  async function saveZip(): Promise<void> {
    if (busy || included.length === 0) return
    const { items, list } = saveItems()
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
    setError('')
    try {
      const blob = await buildZip(items, list, (percent) => setProgress(percent + '%'))
      downloadBlob(blob, resultName() + '.zip')
      say(items.length + '개를 ZIP으로 받았어요.')
    } catch {
      setError('ZIP을 만들지 못했어요. 파일 수를 줄여 다시 해 주세요.')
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
      filesFromDrop(e.dataTransfer, MAX_FILES * 2)
        .then((files) => addFiles(files))
        .catch(() => say('끌어다 놓은 것을 읽지 못했어요. [파일 고르기]로 넣어 주세요.', true))
    },
  }

  const exampleIds = new Set(examples.map((e) => e.id))
  const exampleTo = new Map(examples.map((e) => [e.id, e.to]))
  const shownSlots = exampleRows.map((entry, i) => ({ ...entry, i })).filter(({ row }) => row)
  const hasResult = step === 'review'
  const dirty = hasResult && askedKey !== askKey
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
        <div className="tr-board">
          {/* 전: the names as they came in */}
          <section className="tr-col is-before" data-testid="rename-files">
            <div className="tr-col-head">
              <span className="tr-tag">전</span>
              <strong>지금 이름</strong>
              <span className="tr-count">
                {included.length}개
                {included.length !== rows.length
                  ? ' · ' + (rows.length - included.length) + '개 뺌'
                  : ''}
              </span>
            </div>
            <ul
              className="tr-rows"
              ref={beforeList}
              onScroll={() => syncScroll(beforeList.current, afterList.current)}
            >
              {rows.map((row, i) => (
                <li
                  key={row.id}
                  {...rowHover(row.id)}
                  className={
                    'tr-row' +
                    (row.excluded ? ' is-excluded' : '') +
                    (hover === row.id ? ' is-hover' : '')
                  }
                >
                  <span className="tr-no">{i + 1}</span>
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
                  onChange={(e) => setInstruction(e.target.value)}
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
                            onChange={(e) => setSlot(i, { rowId: e.target.value })}
                          >
                            {included.map((r) => (
                              <option key={r.id} value={r.id}>
                                {r.file.name}
                              </option>
                            ))}
                          </select>
                        </label>
                        <div className="tr-answer-to">
                          <span className="tr-answer-cap">바꿀 이름</span>
                          <input
                            value={slot.to}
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

              {previewPayload && (
                <details className="tr-payload">
                  <summary>AI에 실제로 보내는 내용 보기 (문서 이름만)</summary>
                  <pre>{previewPayload}</pre>
                </details>
              )}
            </div>

            <div className="tr-ask-foot">
              {error ? (
                <p className="tr-msg is-error" role="alert">
                  {error}
                </p>
              ) : missingExamples > 0 && busy === null ? (
                <p className="tr-msg is-need" data-testid="rename-need-examples">
                  예시 답안을 {missingExamples}개 더 적어 주세요
                </p>
              ) : dirty && busy === null ? (
                <p className="tr-msg is-blue">요청이 바뀌었어요. 다시 바꾸면 오른쪽이 바뀌어요.</p>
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
                  disabled={!canAsk || busy !== null}
                  onClick={() => void runAi()}
                >
                  {hasResult ? '다시 바꾸기' : 'AI로 이름 바꾸기'}
                </button>
              )}
              <p className="tr-caption" data-testid="rename-privacy">
                <strong>파일 {included.length}개 · 문서 이름만 보내요.</strong> 파일은 열지도,
                서버로 보내지도 않아요.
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
                {hasResult ? changedCount + '개 바뀜' : 'AI가 바꾸면 채워져요'}
              </span>
            </div>
            <ul
              className="tr-rows"
              ref={afterList}
              onScroll={() => syncScroll(afterList.current, beforeList.current)}
            >
              {rows.map((row) => {
                const final = finals.get(row.id)
                const shown = row.manual ?? row.planned
                const typed = exampleTo.get(row.id)
                if (row.excluded)
                  return (
                    <li key={row.id} {...rowHover(row.id)} className="tr-row is-excluded">
                      <span className="tr-name">빼 둔 파일이에요</span>
                    </li>
                  )
                if (shown === null) {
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
                      (changed ? ' is-changed' : '') +
                      (hover === row.id ? ' is-hover' : '')
                    }
                  >
                    <input
                      value={shown}
                      aria-label={row.file.name + '의 바뀔 이름'}
                      title={final?.name}
                      disabled={busy !== null}
                      onChange={(e) => update(row.id, { manual: e.target.value })}
                    />
                    <span className="tr-ext">{row.ext}</span>
                    {final && final.name !== sanitizeStem(shown) + row.ext && (
                      <span className="tr-badge is-warn" title={'저장 이름: ' + final.name}>
                        번호 붙음
                      </span>
                    )}
                  </li>
                )
              })}
            </ul>
            <div className="tr-col-foot">
              <button
                type="button"
                className="tr-btn is-small"
                disabled={!hasResult || busy !== null || included.length === 0}
                onClick={() => void saveZip()}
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
