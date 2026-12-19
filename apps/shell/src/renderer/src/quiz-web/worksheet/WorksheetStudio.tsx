import { useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { createPortal } from 'react-dom'
import { LANGUAGES, type Question } from '../../quiz-model'
import { layout } from './layout'
import { type Options, type Page, themes, defaults } from './types'
import {
  makePreset,
  parsePreset,
  presetLimit,
  presetOptions,
  readPresets,
  registerPreset,
  type Preset,
} from './settings'
import './studio.css'

interface Props {
  questions: Question[]
  language: string
  onClose: () => void
}
type Mode = Options['mode']
const modes = { student: '학생용', teacher: '교사용', quick: '빠른 채점표' } as const
const filenames = {
  student: '학생용_학습지.pdf',
  teacher: '교사용_정답과해설.pdf',
  quick: '교사용_빠른채점표.pdf',
}
const bank = 'ttokquiz-worksheet-designs-v2'
const storageError = '이 브라우저에 저장할 수 없어요. 설정을 파일로 내보내 주세요.'
const errorText = (e: unknown) =>
  e instanceof Error ? e.message : '작업을 완료하지 못했어요. 다시 시도해 주세요.'
const imageSource = (page: Page) =>
  `data:image/svg+xml;charset=utf-8,${encodeURIComponent(page.svg)}`

function download(blob: Blob, name: string) {
  const link = document.createElement('a')
  link.href = URL.createObjectURL(blob)
  link.download = name
  try {
    link.click()
  } finally {
    window.setTimeout(() => URL.revokeObjectURL(link.href), 30000)
  }
}

// Only the selected audience's pages enter the print document, never the editor behind the dialog.
async function printPages(pages: Page[], mode: Mode, signal: AbortSignal) {
  const frame = document.createElement('iframe')
  frame.setAttribute('aria-hidden', 'true')
  frame.className = 'ws-print'
  document.body.append(frame)
  const dispose = () => frame.remove()
  signal.addEventListener('abort', dispose, { once: true })
  try {
    const doc = frame.contentDocument!
    doc.title = filenames[mode].replace('.pdf', '')
    const style = doc.createElement('style')
    style.textContent =
      '@page {size:A4 portrait;margin:0} body{margin:0} img{display:block;width:210mm;height:296.9mm;object-fit:contain;break-inside:avoid} img + img{break-before:page}'
    doc.head.append(style)
    await Promise.all(
      pages.map((page) => {
        const image = doc.createElement('img')
        image.src = imageSource(page)
        doc.body.append(image)
        return image.decode()
      }),
    )
    signal.throwIfAborted()
    frame.contentWindow!.print()
  } finally {
    signal.removeEventListener('abort', dispose)
    dispose()
  }
}

function Presets({
  options,
  apply,
}: {
  options: Options
  apply: (change: Partial<Options>) => void
}) {
  const [name, setName] = useState('')
  const [saved, setSaved] = useState<Preset[]>([])
  const [message, setMessage] = useState('')
  const file = useRef<HTMLInputElement>(null)
  function read() {
    return readPresets(localStorage.getItem(bank))
  }
  function refresh() {
    try {
      setSaved(read())
    } catch {
      setMessage(storageError)
    }
  }
  function update(item: Preset, remove = false) {
    try {
      const current = read()
      const next = remove
        ? current.filter((p) => p.name !== item.name)
        : registerPreset(current, item)
      localStorage.setItem(bank, JSON.stringify(next))
      setSaved(next)
      setMessage(remove ? '디자인을 삭제했어요.' : '이 브라우저에 등록했어요.')
    } catch (e) {
      setMessage(
        e instanceof DOMException || e instanceof SyntaxError ? storageError : errorText(e),
      )
    }
  }
  function save(exportFile: boolean) {
    try {
      const preset = makePreset(name, options)
      if (exportFile) {
        download(
          new Blob([JSON.stringify(preset)], { type: 'application/json' }),
          '똑딱퀴즈_디자인설정.json',
        )
        setMessage('설정 파일을 내보냈어요.')
      } else update(preset)
    } catch (e) {
      setMessage(errorText(e))
    }
  }
  function applyPreset(preset: Preset) {
    apply(presetOptions(preset))
    setName(preset.name)
    setMessage('미리보기에 적용했어요.')
  }
  async function load(f: File) {
    try {
      if (f.size > presetLimit) throw new Error('4KB 이하의 설정 파일만 열 수 있어요.')
      applyPreset(parsePreset(await f.text()))
      setMessage('미리보기에만 적용했어요. 보관하려면 등록해 주세요.')
    } catch (e) {
      setMessage(errorText(e))
    }
  }
  return (
    <details
      className="ws-presets"
      onToggle={(e) => {
        if (e.currentTarget.open) refresh()
      }}
    >
      <summary>내 디자인 등록·불러오기</summary>
      <p>디자인과 표시 설정만 이 브라우저에 저장해요. 다른 기기에서 쓰려면 파일로 내보내세요.</p>
      <input
        aria-label="디자인 이름"
        placeholder="디자인 이름 (1~24자)"
        maxLength={24}
        value={name}
        onChange={(e) => {
          setName(e.target.value)
          setMessage('')
        }}
      />
      <div className="ws-row">
        <button onClick={() => save(false)}>등록</button>
        <button onClick={() => save(true)}>내보내기</button>
        <button onClick={() => file.current?.click()}>불러오기</button>
        <input
          hidden
          ref={file}
          type="file"
          accept=".json,application/json"
          onChange={(e) => {
            const f = e.target.files?.[0]
            e.target.value = ''
            if (f) void load(f)
          }}
        />
      </div>
      <output>{message}</output>
      {saved.map((p) => (
        <div key={p.name} className="ws-row">
          <button onClick={() => applyPreset(p)}>{p.name}</button>
          <button
            aria-label={`${p.name} 삭제`}
            onClick={() => {
              if (window.confirm(`‘${p.name}’ 디자인을 삭제할까요?`)) update(p, true)
            }}
          >
            삭제
          </button>
        </div>
      ))}
    </details>
  )
}

function Design({
  options,
  change,
}: {
  options: Options
  change: (patch: Partial<Options>) => void
}) {
  const eco = themes[options.style].id === 'eco'
  return (
    <aside aria-label="학습지 설정">
      <div className="ws-themes" role="group" aria-label="디자인 선택">
        {themes.map((theme, style) => (
          <button
            key={theme.id}
            style={{ '--ink': theme.accent } as CSSProperties}
            aria-pressed={style === options.style}
            onClick={() => change({ style })}
          >
            <span className={`ws-sample ws-${theme.id}`} aria-hidden="true">
              <i />
              <i />
              <i />
            </span>
            <span>
              {theme.name}
              <small>{theme.description}</small>
            </span>
          </button>
        ))}
      </div>
      <details className="ws-settings" open={window.matchMedia('(min-width: 761px)').matches}>
        <summary>제목과 인쇄 설정</summary>
        <div className="ws-fields">
          {(
            [
              ['title', '제목'],
              ['subject', '과목'],
              ['grade', '학년'],
            ] as const
          ).map(([key, label]) => (
            <label key={key}>
              {label}
              <input
                value={options[key]}
                placeholder={key === 'title' ? '학습지' : '선택 사항'}
                onChange={(e) => change({ [key]: e.target.value })}
              />
            </label>
          ))}
          {(
            [
              ['showName', '이름 줄 표시'],
              ['mono', eco ? '흑백 고정' : '흑백 인쇄'],
              ['large', '글자 크게'],
              ['roomy', '간격 넉넉히'],
            ] as const
          ).map(([key, label]) => (
            <label key={key}>
              <input
                type="checkbox"
                checked={options[key] || (eco && key === 'mono')}
                disabled={eco && key === 'mono'}
                onChange={(e) => change({ [key]: e.target.checked })}
              />
              {label}
            </label>
          ))}
        </div>
      </details>
      <Presets options={options} apply={change} />
    </aside>
  )
}

export default function WorksheetStudio({ questions, language, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const job = useRef<AbortController | null>(null)
  const [options, setOptions] = useState(defaults)
  const [anchor, setAnchor] = useState({ index: 0, id: '' })
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState('')
  const { mode } = options
  const theme = themes[options.style]
  const { pages, error } = useMemo(() => {
    try {
      return { pages: layout(questions, options), error: '' }
    } catch (e) {
      return { pages: [], error: errorText(e) }
    }
  }, [questions, options])
  const index = Math.max(
    0,
    anchor.id
      ? pages.findIndex((p) => p.ids.includes(anchor.id))
      : Math.min(anchor.index, pages.length - 1),
  )
  const page = pages[index]
  const needsConversion = questions.some(
    (q) => q.type === 'initial-consonant' && !/^[가-힣 ]+$/u.test(q.answer.trim().normalize('NFC')),
  )
  useLayoutEffect(() => {
    const modal = dialog.current!
    const trigger = document.activeElement
    modal.showModal()
    return () => {
      job.current?.abort()
      modal.close()
      if (trigger instanceof HTMLElement) trigger.focus({ preventScroll: true })
    }
  }, [])

  function cancel() {
    job.current?.abort()
    job.current = null
    setBusy(false)
  }
  function change(patch: Partial<Options>) {
    cancel()
    setFailure('')
    if (page) setAnchor({ index, id: anchor.id || page.ids[0] || '' })
    setOptions((prev) => ({ ...prev, ...patch }))
  }
  async function output(action: 'print' | 'pdf' | 'zip') {
    if (!page || job.current) return
    const controller = new AbortController()
    job.current = controller
    const { signal } = controller
    setBusy(true)
    setFailure('')
    try {
      if (action === 'print') return await printPages(pages, mode, signal)
      const { buildPdf } = await import('./pdf')
      signal.throwIfAborted()
      if (action === 'pdf') {
        const pdf = await buildPdf(pages)
        signal.throwIfAborted()
        download(new Blob([new Uint8Array(pdf)], { type: 'application/pdf' }), filenames[mode])
      } else {
        const { default: JSZip } = await import('jszip')
        const zip = new JSZip()
        for (const role of ['student', mode === 'quick' ? 'quick' : 'teacher'] as const) {
          signal.throwIfAborted()
          const bytes = await buildPdf(
            role === mode ? pages : layout(questions, { ...options, mode: role }),
          )
          zip.file(filenames[role], bytes)
        }
        signal.throwIfAborted()
        const blob = await zip.generateAsync({ type: 'blob' })
        signal.throwIfAborted()
        download(blob, '학습지_학생용과_교사용.zip')
      }
    } catch (e) {
      if (!signal.aborted) setFailure(errorText(e))
    } finally {
      if (job.current === controller) {
        job.current = null
        setBusy(false)
      }
    }
  }
  const roleLabel = mode === 'quick' ? '교사용 빠른 채점표' : modes[mode]
  const status =
    page && theme.id === 'eco'
      ? page.copies === 2
        ? '한 장에 두 부'
        : '반쪽을 넘어 한 장에 한 부'
      : 'A4 세로'
  return createPortal(
    <dialog
      ref={dialog}
      className="ws-studio"
      aria-labelledby="ws-title"
      onCancel={(e) => {
        e.preventDefault()
        onClose()
      }}
    >
      <header>
        <h2 id="ws-title">학습지 디자인실</h2>
        <span>
          {LANGUAGES.find((l) => l.code === language)?.label ?? language} · {questions.length}문항
        </span>
        <button onClick={onClose}>닫기</button>
      </header>
      <div className="ws-content">
        <Design options={options} change={change} />
        <section className="ws-view" aria-label="학습지 미리보기">
          <div className="ws-toolbar">
            <div className="ws-row" role="group" aria-label="출력 종류">
              {(Object.keys(modes) as Mode[]).map((key) => (
                <button key={key} aria-pressed={key === mode} onClick={() => change({ mode: key })}>
                  {modes[key]}
                </button>
              ))}
            </div>
            {page && (
              <div className="ws-row">
                <button
                  disabled={index === 0}
                  onClick={() => setAnchor({ index: index - 1, id: '' })}
                >
                  이전
                </button>
                <span aria-live="polite">
                  {index + 1} / {pages.length}쪽
                </span>
                <button
                  disabled={index === pages.length - 1}
                  onClick={() => setAnchor({ index: index + 1, id: '' })}
                >
                  다음
                </button>
              </div>
            )}
          </div>
          {needsConversion && (
            <label className="ws-conversion">
              <input
                type="checkbox"
                checked={options.convertInitials}
                onChange={(e) => change({ convertInitials: e.target.checked })}
              />
              한글 외 문자가 있는 초성 문제를 단답형으로 전환
            </label>
          )}
          {error ? (
            <p role="alert">{error}</p>
          ) : (
            page && (
              <div className="ws-paper" key={`${mode}-${index}`}>
                <img src={imageSource(page)} alt={`${theme.name} ${roleLabel} ${index + 1}쪽`} />
              </div>
            )
          )}
        </section>
      </div>
      <footer>
        {failure && <p role="alert">{failure}</p>}
        <span role="status">
          {busy
            ? '출력 준비 중…'
            : page
              ? `${theme.name} · ${status} · ${pages.length}쪽`
              : '설정을 확인해 주세요.'}
        </span>
        {busy ? (
          <button onClick={cancel}>취소</button>
        ) : (
          <>
            <button disabled={!page} onClick={() => void output('print')}>
              인쇄
            </button>
            <button disabled={!page} onClick={() => void output('zip')}>
              학생용 + {mode === 'quick' ? '채점표' : '교사용'} ZIP
            </button>
            <button className="ws-primary" disabled={!page} onClick={() => void output('pdf')}>
              {roleLabel} PDF 다운로드
            </button>
          </>
        )}
      </footer>
    </dialog>,
    document.body,
  )
}
