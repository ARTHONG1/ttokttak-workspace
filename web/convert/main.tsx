import React, { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import type { ConvertTarget, ConvertRunResult } from '../../apps/shell/src/shared/convert-api'
import '../../apps/shell/src/renderer/src/special-features.css'
import '../../apps/shell/src/renderer/src/convert/ttok-convert.css'
import '../../apps/shell/src/renderer/src/sign-web/sign-web.css'
import './style.css'

type Target = ConvertTarget & { local: boolean }
type Result = Extract<ConvertRunResult, { ok: true }>
declare const __CONVERT_CATALOG__: Record<string, Target[]>
const catalog = __CONVERT_CATALOG__
const accept = Object.keys(catalog)
  .map((x) => '.' + x)
  .join(',')
const FirstPage = lazy(() => import('./preview'))
const locationLabel = (target: Target) =>
  target.local ? '이 PC에서 변환' : '서버에서 변환 후 바로 삭제'
const failed = '문서를 바꾸지 못했어요. 파일이 손상됐거나 암호가 걸려 있지 않은지 확인해 주세요.'
const size = (n: number) =>
  n < 1048576 ? Math.ceil(n / 1024) + 'KB' : (n / 1048576).toFixed(1) + 'MB'

async function remote(
  file: File,
  ext: string,
  target: Target,
  signal: AbortSignal,
): Promise<ConvertRunResult> {
  // A raw request deliberately carries neither the file name nor a session identifier.
  const response = await fetch('/__web/convert', {
    method: 'POST',
    cache: 'no-store',
    credentials: 'omit',
    referrerPolicy: 'origin',
    signal,
    headers: {
      'Content-Type': 'application/octet-stream',
      'X-Convert-From': ext,
      'X-Convert-To': target.format,
    },
    body: file,
  })
  if (!response.ok) {
    const error =
      response.status === 429
        ? '지금 변환 요청이 많아요. 잠시 후 다시 해 주세요.'
        : response.status === 413
          ? '서버에서 변환할 수 있는 파일 크기를 넘었어요.'
          : response.status === 504
            ? '변환 시간이 너무 길어 중단했어요.'
            : failed
    return { ok: false, error }
  }
  const data = new Uint8Array(await response.arrayBuffer())
  const start = Number(response.headers.get('X-Convert-Meta'))
  const length = Number(response.headers.get('X-Convert-Size'))
  if (!(start > 0 && length > 0 && start + length <= data.length))
    throw new Error('invalid conversion')
  const { facts, warnings, previewSvg } = JSON.parse(
    new TextDecoder().decode(data.subarray(0, start)),
  )
  const bytes = data.subarray(start, start + length)
  const previewPdf =
    target.format === 'pdf'
      ? bytes
      : data.length > start + length
        ? data.subarray(start + length)
        : undefined
  return {
    ok: true,
    bytes,
    facts,
    warnings,
    previewSvg,
    previewPdf,
    extension: target.extension,
    fileName: file.name.slice(0, -ext.length) + target.extension,
  }
}

function Download({ result }: { result: Result }) {
  const [url, setUrl] = useState('')
  useEffect(() => {
    const href = URL.createObjectURL(
      new Blob([result.bytes as BlobPart], { type: 'application/octet-stream' }),
    )
    setUrl(href)
    return () => URL.revokeObjectURL(href)
  }, [result])
  return (
    <a
      className="sf-primary tc-download"
      href={url || undefined}
      download={result.fileName}
      data-testid="tc-download"
    >
      내려받기
    </a>
  )
}

function Convert() {
  const input = useRef<HTMLInputElement>(null)
  const job = useRef<AbortController | null>(null)
  const [file, setFile] = useState<File>()
  const [target, setTarget] = useState<Target>()
  const [made, setMade] = useState<Result>()
  const [error, setError] = useState('')
  const [drag, setDrag] = useState(false)
  const ext = file?.name.split('.').pop()?.toLowerCase() ?? ''
  const stage = made ? 4 : target ? 3 : file ? 2 : 1
  function reset() {
    job.current?.abort()
    job.current = null
    setTarget(undefined)
    setError('')
    setMade(undefined)
  }
  useEffect(() => {
    const clear = () => {
      reset()
      setFile(undefined)
    }
    window.addEventListener('pagehide', clear)
    return () => window.removeEventListener('pagehide', clear)
  }, [])
  function pick(files: FileList | null) {
    if (!files?.length || job.current) return
    const next = files[0]
    if (files.length !== 1) return setError('문서를 한 개씩 골라 주세요.')
    if (
      !next.size ||
      !Object.hasOwn(catalog, next.name.match(/\.(\w+)$/)?.[1]?.toLowerCase() ?? '')
    )
      return setError('비어 있지 않은 지원 형식의 파일을 골라 주세요.')
    if (next.size > 100 * 1024 * 1024) return setError('100MB 이하의 문서를 골라 주세요.')
    reset()
    setFile(next)
  }
  async function run(to: Target) {
    if (!file || job.current) return
    if (!to.local && file.size > 32 * 1024 * 1024)
      return setError('서버 변환은 32MB 이하의 문서만 가능해요.')
    const controller = new AbortController()
    job.current = controller
    setTarget(to)
    setError('')
    try {
      const result = to.local
        ? await (await import('./browser')).convertLocal(file, to.format)
        : await remote(file, ext, to, controller.signal)
      if (controller.signal.aborted) return
      if (result.ok) setMade(result)
      else {
        setTarget(undefined)
        setError(result.error)
      }
    } catch {
      if (!controller.signal.aborted) {
        setTarget(undefined)
        setError(failed)
      }
    } finally {
      if (job.current === controller) job.current = null
    }
  }
  return (
    <div
      className="sf sf-web"
      onDragOver={(e) => {
        e.preventDefault()
        setDrag(true)
      }}
      onDragLeave={() => setDrag(false)}
      onDrop={(e) => {
        e.preventDefault()
        setDrag(false)
        pick(e.dataTransfer.files)
      }}
    >
      <main className={'sf-page tc-root' + (drag ? ' is-drop-over' : '')} data-testid="tc-root">
        <div className="sf-page-bar">
          <a href="/" className="sf-back">
            ← 똑딱작업실 전체 기능
          </a>
        </div>
        <header className="sf-page-head">
          <span className="sf-card-icon tc-head-icon" aria-hidden="true">
            <svg
              viewBox="0 0 24 24"
              width="28"
              height="28"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M4 8h16l-5-5m5 13H4l5 5" />
            </svg>
          </span>
          <div className="sf-page-title">
            <h1>똑딱변환</h1>
            <p>문서를 고른 뒤 원하는 형식으로 바꿔 내려받아요.</p>
          </div>
        </header>
        <ol className="tc-stages" aria-label="진행 순서">
          {['문서 선택', '형식 선택', '변환', '내려받기'].map((label, i) => (
            <li key={label} className={stage === i + 1 ? 'is-now' : stage > i + 1 ? 'is-done' : ''}>
              <span className="tc-stage-no">{i + 1}</span>
              {label}
            </li>
          ))}
        </ol>
        <input
          ref={input}
          hidden
          type="file"
          accept={accept}
          onChange={(e) => {
            pick(e.target.files)
            e.target.value = ''
          }}
        />
        {!file ? (
          <section className={'tc-drop' + (drag ? ' is-over' : '')}>
            <h2>변환할 문서를 골라 주세요</h2>
            <p>한글 · 워드 · ODT · 엑셀 · PPT · PDF · JPG · PNG</p>
            <button
              className="sf-primary tc-drop-button"
              data-testid="tc-open"
              onClick={() => input.current?.click()}
            >
              문서 선택
            </button>
            <p>이곳에 파일을 끌어다 놓아도 돼요.</p>
            <p>이 PC에서 최대 100MB · 서버에서 최대 32MB</p>
          </section>
        ) : (
          <div className="tc-file">
            <span className="tc-badge tc-badge-source">{ext.toUpperCase()}</span>
            <span className="tc-file-name">
              {file.name} <small>{size(file.size)}</small>
            </span>
            <button
              className="sf-secondary tc-file-change"
              disabled={stage === 3}
              onClick={() => {
                reset()
                setFile(undefined)
              }}
            >
              문서 비우기
            </button>
          </div>
        )}
        {error && (
          <p className="sf-error" role="alert">
            {error}
          </p>
        )}
        {!target && (
          <p className="privacy">
            파일을 고르는 것만으로는 전송되지 않아요. 서버 변환을 선택하면 원본 파일명 없이
            전송하고, 변환이 끝나거나 중단되면 서버의 작업 파일을 바로 삭제해요.
          </p>
        )}
        {file && !target && (
          <>
            <h2 className="tc-section-title">어떤 형식으로 바꿀까요?</h2>
            <div className="tc-cards">
              {catalog[ext].map((t) => (
                <button
                  key={t.format}
                  className="tc-card"
                  data-testid={'tc-target-' + t.format}
                  onClick={() => void run(t)}
                >
                  <span className={'tc-badge tc-badge-' + t.format}>{t.format.toUpperCase()}</span>
                  <span className="tc-card-title">{t.title}</span>
                  <span className="tc-card-sum">{t.summary}</span>
                  <span className="tc-card-flow">{t.steps.join(' → ')}</span>
                  <strong className={t.local ? 'local' : 'server'}>{locationLabel(t)}</strong>
                </button>
              ))}
            </div>
          </>
        )}
        {target && !made && (
          <section className="sf-box tc-work" role="status">
            <h2>{target.title} 형식으로 바꾸고 있어요</h2>
            <p>{target.steps.join(' → ')}</p>
            <p>{locationLabel(target)}</p>
            {!target.local && (
              <button className="sf-secondary" onClick={reset}>
                변환 취소
              </button>
            )}
          </section>
        )}
        {target && made && (
          <section className="tc-result" data-testid="tc-result">
            <div className="tc-preview">
              {made.previewPdf ? (
                <Suspense fallback="미리보기 준비 중…">
                  <FirstPage pdf={made.previewPdf} />
                </Suspense>
              ) : made.previewSvg ? (
                <img
                  className="tc-preview-page"
                  alt="첫 쪽 미리보기"
                  src={'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(made.previewSvg)}
                />
              ) : (
                <span className={'tc-badge tc-badge-' + target.format}>{target.title}</span>
              )}
            </div>
            <div className="sf-box tc-result-side">
              <h2>다 바꿨어요</h2>
              <p className="tc-result-name">
                {made.fileName}
                <span>{[size(made.bytes.length), ...made.facts].join(' · ')}</span>
              </p>
              {made.warnings.length > 0 && (
                <ul className="tc-warn">
                  {made.warnings.map((w, i) => (
                    <li key={i}>{w}</li>
                  ))}
                </ul>
              )}
              <p>{target.steps.join(' → ')}</p>
              <p>{target.local ? '이 PC에서 변환했어요.' : '서버의 작업 파일을 삭제했어요.'}</p>
              <Download result={made} />
              <button className="sf-secondary" onClick={reset}>
                다른 형식으로 바꾸기
              </button>
            </div>
          </section>
        )}
      </main>
    </div>
  )
}
createRoot(document.getElementById('root')!).render(<Convert />)
