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

export function TtokRename({
  onBack,
  backLabel,
}: {
  onBack: () => void
  backLabel: string
}): ReactElement {
  const [rows, setRows] = useState<Row[]>([])
  const [instruction, setInstruction] = useState('')
  const [format, setFormat] = useState('')
  const [slots, setSlots] = useState<ExampleSlot[]>(() => emptySlots())
  const [step, setStep] = useState<Step>('teach')
  const [busy, setBusy] = useState<null | 'ai' | 'save'>(null)
  const [progress, setProgress] = useState('')
  const [error, setError] = useState('')
  const [summary, setSummary] = useState('')
  const [dropOver, setDropOver] = useState(false)
  const [toast, say] = useToast()
  const fileInput = useRef<HTMLInputElement>(null)
  const folderInput = useRef<HTMLInputElement>(null)
  const stopper = useRef<AbortController | null>(null)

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

  function addFiles(list: FileList | File[]): void {
    const incoming = Array.from(list).filter((file) => !isJunkFile(file.name))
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
    return JSON.stringify(aiPayload(instruction, first, newMaskTable(), examples, format), null, 2)
  }, [canAsk, instruction, included, examples, format])

  async function runAi(): Promise<void> {
    if (busy || !canAsk) return
    const controller = new AbortController()
    stopper.current = controller
    setBusy('ai')
    setError('')
    setSummary('')
    const table = newMaskTable()
    const parts = batches()
    const results = new Map<string, string>()
    let firstPlan: AiPlan | null = null
    try {
      // the payloads are made (and masked) up front, in order; up to PARALLEL batches are asked
      // at once, and the answers are used in batch order below, as before
      const payloads = parts.map((part) => aiPayload(instruction, part, table, examples, format))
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
      // the files the person wrote an example for get exactly that name
      let offExample = 0
      for (const example of examples) {
        const made = results.get(example.id)
        if (made !== undefined && sanitizeStem(made) !== sanitizeStem(example.to)) offExample++
        results.set(example.id, example.to)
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
          (offExample > 0 ? ' 예시와 다르게 나온 것이 있었어요. 한번 훑어 봐 주세요.' : ''),
      )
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
      addFiles(e.dataTransfer.files)
    },
  }

  const screen: 'files' | Step = rows.length === 0 ? 'files' : step
  const shownSlots = exampleRows.map((entry, i) => ({ ...entry, i })).filter(({ row }) => row)

  return (
    <div className={'tr-root' + (dropOver ? ' is-drop-over' : '')} {...dropHandlers}>
      <div className="tr-top">
        <Back onClick={onBack} label={backLabel} />
        <span className="tr-brand">
          <RenameIcon size={18} />
          똑딱파일명
        </span>
      </div>
      <input
        ref={fileInput}
        type="file"
        multiple
        hidden
        onChange={(e) => {
          if (e.target.files) addFiles(e.target.files)
          e.target.value = ''
        }}
      />
      <input
        ref={folderInput}
        type="file"
        multiple
        hidden
        onChange={(e) => {
          if (e.target.files) addFiles(e.target.files)
          e.target.value = ''
        }}
      />

      {screen === 'files' && (
        <main className="tr-screen" data-testid="rename-step-files">
          <h1 className="tr-title">
            이름을 바꿀 파일을
            <br />
            넣어 주세요
          </h1>
          <p className="tr-lead">여러 사람에게 받은 파일 이름을 한 모양으로 맞춰 드려요.</p>
          <button
            type="button"
            className={'tr-drop' + (dropOver ? ' is-over' : '')}
            onClick={() => fileInput.current?.click()}
          >
            <span className="tr-drop-icon">
              <RenameIcon size={30} />
            </span>
            <strong>파일 고르기</strong>
            <span>또는 여기로 끌어다 놓기</span>
          </button>
          <button type="button" className="tr-link" onClick={() => folderInput.current?.click()}>
            폴더째 넣기
          </button>
          <p className="tr-safe">
            파일은 이 컴퓨터 밖으로 나가지 않아요. AI에는 이름만 보내요(전화번호 같은 번호는
            가려요).
          </p>
        </main>
      )}

      {screen === 'teach' && (
        <main className="tr-screen" data-testid="rename-step-teach">
          <div className="tr-files-chip">
            <span>
              파일 {rows.length}개 ·{' '}
              {sizeText(totalBytes(rows.map((r) => ({ file: r.file, name: '' }))))}
            </span>
            <button
              type="button"
              className="tr-link"
              disabled={busy !== null}
              onClick={() => fileInput.current?.click()}
            >
              더 넣기
            </button>
            <button type="button" className="tr-link" disabled={busy !== null} onClick={clearAll}>
              비우기
            </button>
          </div>
          <h1 className="tr-title">
            {needExamples > 1 ? needExamples + '개만' : '하나만'} 직접 바꿔
            <br />
            보여 주세요
          </h1>
          <p className="tr-lead">나머지는 AI가 똑같은 모양으로 바꿔요.</p>

          <div className="tr-answers" data-testid="rename-examples">
            {shownSlots.map(({ slot, row, i }) => (
              <div className="tr-answer" key={i}>
                <label className="tr-answer-from">
                  <span className="tr-sr">{'답안 ' + (i + 1) + '의 원래 파일'}</span>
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
                  <input
                    value={slot.to}
                    aria-label={'답안 ' + (i + 1) + '의 바꿀 이름'}
                    placeholder={i === 0 ? '예: 가나초_홍길동_연수이수증' : '이렇게 바꿀래요'}
                    disabled={busy !== null}
                    onChange={(e) => setSlot(i, { to: e.target.value, rowId: row?.id ?? null })}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && canAsk) void runAi()
                    }}
                  />
                  <span className="tr-ext">{row?.ext}</span>
                </div>
              </div>
            ))}
          </div>
          {slots.length < EXAMPLE_SLOTS && included.length > slots.length && busy === null && (
            <button
              type="button"
              className="tr-link tr-add"
              onClick={() => setSlots((prev) => [...prev, { rowId: null, to: '' }])}
            >
              + 하나 더 보여 주기
            </button>
          )}

          <details className="tr-more">
            <summary>원하는 양식이나 요청 덧붙이기 (선택)</summary>
            <input
              className="tr-field"
              data-testid="rename-format"
              maxLength={200}
              value={format}
              placeholder="양식 예: 학교명_이름_연수이수증"
              aria-label="이름 양식"
              disabled={busy !== null}
              onChange={(e) => setFormat(e.target.value)}
            />
            <textarea
              className="tr-field"
              rows={2}
              maxLength={1000}
              value={instruction}
              placeholder="요청 예: 학교 이름이 없는 파일은 맨 앞을 '확인필요'로 해 줘"
              aria-label="덧붙일 요청"
              disabled={busy !== null}
              onChange={(e) => setInstruction(e.target.value)}
            />
            {previewPayload && (
              <details className="tr-payload">
                <summary>AI에 보내는 내용 보기</summary>
                <pre>{previewPayload}</pre>
              </details>
            )}
          </details>

          {error && (
            <p className="tr-error" role="alert">
              {error}
            </p>
          )}

          <div className="tr-cta">
            {missingExamples > 0 && busy === null && (
              <p className="tr-cta-hint" data-testid="rename-need-examples">
                {missingExamples}개 더 적으면 시작할 수 있어요
              </p>
            )}
            {busy === 'ai' ? (
              <button type="button" className="tr-cta-btn is-busy" onClick={stop}>
                <span className="sf-spinner" />
                AI가 바꾸는 중{progress ? ' ' + progress : ''} · 멈추기
              </button>
            ) : (
              <button
                type="button"
                className="tr-cta-btn"
                disabled={!canAsk || busy !== null}
                onClick={() => void runAi()}
              >
                나머지 {Math.max(0, included.length - examples.length)}개 바꾸기
              </button>
            )}
          </div>
        </main>
      )}

      {screen === 'review' && (
        <main className="tr-screen" data-testid="rename-step-review">
          <h1 className="tr-title">
            {changedCount}개 이름을
            <br />
            바꿨어요
          </h1>
          <p className="tr-lead">
            {summary || '이름을 눌러 직접 고칠 수 있어요.'}
            {included.length !== rows.length
              ? ' · ' + (rows.length - included.length) + '개 뺌'
              : ''}
          </p>

          <ul className="tr-list">
            {rows.map((row) => {
              const final = finals.get(row.id)
              const shown = row.manual ?? row.planned ?? row.stem
              const changed = final && final.name !== row.file.name
              return (
                <li
                  key={row.id}
                  className={
                    'tr-item' + (row.excluded ? ' is-excluded' : changed ? ' is-changed' : '')
                  }
                >
                  <div className="tr-item-body">
                    <span className="tr-old" title={row.file.name}>
                      {row.file.name}
                    </span>
                    {row.excluded ? (
                      <span className="tr-muted">받지 않음</span>
                    ) : (
                      <div className="tr-new">
                        <input
                          value={shown}
                          aria-label={row.file.name + '의 바뀔 이름'}
                          onChange={(e) => update(row.id, { manual: e.target.value })}
                        />
                        <span className="tr-ext">{row.ext}</span>
                      </div>
                    )}
                    {!row.excluded && final && final.name !== sanitizeStem(shown) + row.ext && (
                      <span className="tr-note">→ {final.name}</span>
                    )}
                  </div>
                  <button
                    type="button"
                    className="tr-link"
                    onClick={() => update(row.id, { excluded: !row.excluded })}
                  >
                    {row.excluded ? '넣기' : '빼기'}
                  </button>
                </li>
              )
            })}
          </ul>

          {error && (
            <p className="tr-error" role="alert">
              {error}
            </p>
          )}

          <div className="tr-cta">
            <div className="tr-cta-row">
              <button
                type="button"
                className="tr-cta-btn is-soft"
                disabled={busy !== null}
                onClick={() => {
                  setError('')
                  setStep('teach')
                }}
              >
                다시 하기
              </button>
              <button
                type="button"
                className="tr-cta-btn"
                disabled={busy !== null || included.length === 0}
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
          </div>
        </main>
      )}
      <ToastView toast={toast} />
    </div>
  )
}
