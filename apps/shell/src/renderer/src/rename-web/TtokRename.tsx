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

const EXAMPLES = [
  '띄어쓰기·밑줄을 정리하고 (1), 복사본, 최종 같은 꼬리는 지워 줘',
  '학교 이름이 없는 파일은 맨 앞을 "확인필요"로 해 줘',
  '끝에 01, 02 번호를 붙여 줘',
]

/** name patterns people often want, one tap to fill the 양식 box */
const FORMATS = ['학교명_이름_연수이수증', '이름_문서종류', '학교명_결과보고서']

/** how many "this file → this name" examples the page asks for */
const EXAMPLE_SLOTS = 3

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
  const [history, setHistory] = useState<Array<Array<string | null>>>([])
  const [instruction, setInstruction] = useState('')
  const [format, setFormat] = useState('')
  const [slots, setSlots] = useState<ExampleSlot[]>(() =>
    Array.from({ length: EXAMPLE_SLOTS }, () => ({ rowId: null, to: '' })),
  )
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

  function remember(): void {
    setHistory((prev) => [...prev.slice(-19), rows.map((row) => row.planned)])
  }

  function undo(): void {
    const last = history[history.length - 1]
    if (!last) return
    setHistory((prev) => prev.slice(0, -1))
    setRows((prev) => prev.map((row, i) => ({ ...row, planned: i < last.length ? last[i] : null })))
    setSummary('')
  }

  function resetAll(): void {
    remember()
    setRows((prev) => prev.map((row) => ({ ...row, planned: null, manual: null })))
    setSummary('')
  }

  function clearAll(): void {
    stopper.current?.abort()
    setRows([])
    setHistory([])
    setSlots(Array.from({ length: EXAMPLE_SLOTS }, () => ({ rowId: null, to: '' })))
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
      remember()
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
            ? ' 예시와 다르게 나온 것이 있었어요. 아래 바뀔 이름을 한번 훑어 봐 주세요.'
            : ''),
      )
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

  return (
    <div className={'sf-page tr-root' + (dropOver ? ' is-drop-over' : '')} {...dropHandlers}>
      <div className="sf-page-bar">
        <Back onClick={onBack} label={backLabel} />
      </div>
      <header className="sf-page-head">
        <span className="sf-card-icon">
          <RenameIcon />
        </span>
        <div className="sf-page-title">
          <h1>똑딱파일명</h1>
          <p>여러 사람에게 받은 파일의 이름을 한 가지 모양으로 한꺼번에 맞춰요.</p>
        </div>
      </header>

      <p className="tr-safe">
        파일과 파일 내용은 이 컴퓨터 안에서만 다뤄요. AI에는 파일 이름(전화번호·주민번호 같은 번호는
        가림)과 요청 글만 보내요. 원래 파일은 바꾸지 않고, 새 이름으로 된 복사본을 저장해요.
      </p>

      <div className="sf-stack">
        <section className="sf-box">
          <div className="sf-box-head">
            <div>
              <h2>1. 파일 넣기</h2>
              <p className="sf-box-sub">
                {rows.length
                  ? rows.length +
                    '개 · ' +
                    sizeText(totalBytes(rows.map((r) => ({ file: r.file, name: '' }))))
                  : '여기에 파일이나 폴더를 끌어다 놓아도 돼요.'}
              </p>
            </div>
            <div className="sf-btn-row">
              <button
                type="button"
                className="sf-secondary sf-sm"
                onClick={() => fileInput.current?.click()}
              >
                파일 고르기
              </button>
              <button
                type="button"
                className="sf-secondary sf-sm"
                onClick={() => folderInput.current?.click()}
              >
                폴더 고르기
              </button>
              {rows.length > 0 && (
                <button
                  type="button"
                  className="sf-text-btn"
                  onClick={clearAll}
                  disabled={busy !== null}
                >
                  모두 비우기
                </button>
              )}
            </div>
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
          {rows.length === 0 && (
            <button
              type="button"
              className={'tr-drop' + (dropOver ? ' is-over' : '')}
              onClick={() => fileInput.current?.click()}
            >
              <RenameIcon size={34} />
              <strong>정리할 파일을 끌어다 놓거나 눌러서 고르세요</strong>
              <span>예: 학교마다 제각각 보내 온 연수 이수증, 계획서, 결과 보고서</span>
            </button>
          )}
        </section>

        {rows.length > 0 && (
          <section className="sf-box">
            <div className="sf-box-head">
              <div>
                <h2>2. 어떻게 바꿀지 알려 주기</h2>
                <p className="sf-box-sub">
                  양식을 적고, 파일 2~3개를 그 양식대로 직접 바꿔 보여 주세요. AI가 나머지를 똑같이
                  맞춰요.
                </p>
              </div>
            </div>
            <p className="tr-ask-label tr-ask-label-first">① 이름 양식</p>
            <input
              className="tr-format"
              data-testid="rename-format"
              maxLength={200}
              value={format}
              placeholder="예: 학교명_이름_연수이수증"
              aria-label="이름 양식"
              onChange={(e) => setFormat(e.target.value)}
            />
            <div className="tr-chips">
              {FORMATS.map((text) => (
                <button
                  key={text}
                  type="button"
                  className="tr-chip"
                  onClick={() => setFormat(text)}
                >
                  {text}
                </button>
              ))}
            </div>
            <p className="tr-ask-label">② 모범 답안 (2개는 꼭, 이 파일은 이렇게)</p>
            <div className="tr-examples" data-testid="rename-examples">
              {exampleRows.map(({ slot, row }, i) => (
                <div className="tr-example" key={i}>
                  <span className="tr-example-no">답안 {i + 1}</span>
                  <select
                    className="tr-example-from"
                    aria-label={'답안 ' + (i + 1) + '의 원래 파일'}
                    value={row?.id ?? ''}
                    onChange={(e) => setSlot(i, { rowId: e.target.value })}
                  >
                    {included.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.file.name}
                      </option>
                    ))}
                  </select>
                  <span className="tr-example-arrow" aria-hidden="true">
                    →
                  </span>
                  <div className="tr-new tr-example-to">
                    <input
                      value={slot.to}
                      aria-label={'답안 ' + (i + 1) + '의 바꿀 이름'}
                      placeholder={i === 0 ? '예: 가나초_홍길동_연수이수증' : '양식대로 바꾼 이름'}
                      onChange={(e) => setSlot(i, { to: e.target.value, rowId: row?.id ?? null })}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void runAi()
                      }}
                    />
                    <span className="tr-ext">{row?.ext}</span>
                  </div>
                </div>
              ))}
            </div>
            <p className="tr-ask-label">③ 덧붙일 말 (선택)</p>
            <textarea
              className="tr-ask"
              rows={2}
              maxLength={1000}
              value={instruction}
              placeholder="예: 학교 이름이 없는 파일은 맨 앞을 '확인필요'로 해 줘"
              onChange={(e) => setInstruction(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void runAi()
              }}
            />
            <div className="tr-chips">
              {EXAMPLES.map((text) => (
                <button
                  key={text}
                  type="button"
                  className="tr-chip"
                  onClick={() => setInstruction(text)}
                >
                  {text}
                </button>
              ))}
            </div>
            <div className="tr-ask-row">
              {busy === 'ai' ? (
                <button type="button" className="sf-secondary" onClick={stop}>
                  <span className="sf-spinner" />
                  멈추기 {progress}
                </button>
              ) : (
                <button
                  type="button"
                  className="sf-primary"
                  disabled={!canAsk || busy !== null}
                  onClick={() => void runAi()}
                >
                  AI로 이름 바꾸기
                </button>
              )}
              <button
                type="button"
                className="sf-secondary"
                disabled={history.length === 0 || busy !== null}
                onClick={undo}
              >
                되돌리기
              </button>
              <button
                type="button"
                className="sf-text-btn"
                disabled={busy !== null}
                onClick={resetAll}
              >
                처음 이름으로
              </button>
            </div>
            {missingExamples > 0 && busy === null && (
              <p className="tr-summary" data-testid="rename-need-examples">
                모범 답안을 {missingExamples}개 더 적어 주세요. 파일을 골라 바꿀 이름을 적으면 AI가
                나머지를 똑같이 맞춰요.
              </p>
            )}
            {summary && <p className="tr-summary">{summary}</p>}
            {previewPayload && (
              <details className="tr-payload">
                <summary>AI에 보내는 내용 보기</summary>
                <pre>{previewPayload}</pre>
              </details>
            )}
          </section>
        )}

        {rows.length > 0 && (
          <section className="sf-box">
            <div className="sf-box-head">
              <div>
                <h2>3. 확인하고 저장하기</h2>
                <p className="sf-box-sub">
                  바뀔 이름은 눌러서 직접 고칠 수 있어요. {changedCount}개가 바뀌어요
                  {included.length !== rows.length
                    ? ' · ' + (rows.length - included.length) + '개 뺌'
                    : ''}
                  .
                </p>
              </div>
              <div className="sf-btn-row">
                <button
                  type="button"
                  className="sf-primary sf-sm"
                  disabled={busy !== null || included.length === 0}
                  onClick={() => void saveZip()}
                >
                  {included.length === 1 ? '내려받기' : 'ZIP으로 받기'}
                </button>
              </div>
            </div>
            {busy === 'save' && (
              <p className="tr-summary">
                <span className="sf-spinner" /> 저장하는 중 {progress}
              </p>
            )}
            <div className="sf-table-wrap tr-table-wrap">
              <table className="sf-table tr-table">
                <thead>
                  <tr>
                    <th className="tr-col-no">#</th>
                    <th>원래 이름</th>
                    <th>바뀔 이름</th>
                    <th className="tr-col-act" />
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row, i) => {
                    const final = finals.get(row.id)
                    const shown = row.manual ?? row.planned ?? row.stem
                    const changed = final && final.name !== row.file.name
                    return (
                      <tr
                        key={row.id}
                        className={row.excluded ? 'is-excluded' : changed ? 'is-changed' : ''}
                      >
                        <td className="tr-col-no">{i + 1}</td>
                        <td className="tr-old" title={row.file.name}>
                          {row.file.name}
                        </td>
                        <td>
                          {row.excluded ? (
                            <span className="tr-muted">저장하지 않음</span>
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
                          {!row.excluded &&
                            final &&
                            final.name !== sanitizeStem(shown) + row.ext && (
                              <span className="tr-note">→ {final.name}</span>
                            )}
                        </td>
                        <td className="tr-col-act">
                          <button
                            type="button"
                            className="sf-text-btn"
                            onClick={() => update(row.id, { excluded: !row.excluded })}
                          >
                            {row.excluded ? '넣기' : '빼기'}
                          </button>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          </section>
        )}
        {error && (
          <p className="sf-error tr-error" role="alert">
            {error}
          </p>
        )}
      </div>
      <ToastView toast={toast} />
    </div>
  )
}
