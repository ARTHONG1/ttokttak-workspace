import { GlobalWorkerOptions, getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs'
import workerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url'
import React, { useRef, useState, useEffect, type ReactElement } from 'react'
GlobalWorkerOptions.workerSrc = workerUrl
/** the CJK CMaps, standard fonts and wasm decoders the build copies next to the page */
function docOptions() {
  const assets = new URL('pdfjs/', document.baseURI).href
  return {
    cMapUrl: assets + 'cmaps/',
    cMapPacked: true,
    standardFontDataUrl: assets + 'standard_fonts/',
    wasmUrl: assets + 'wasm/',
    isEvalSupported: false,
  }
}

export default function FirstPage({ pdf }: { pdf: Uint8Array }): ReactElement {
  const canvas = useRef<HTMLCanvasElement>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let cancelled = false
    setFailed(false)
    const task = getDocument({ data: pdf.slice(), ...docOptions() })
    void (async () => {
      try {
        const doc = await task.promise
        const page = await doc.getPage(1)
        const base = page.getViewport({ scale: 1 })
        const scale = Math.min(2, 520 / base.width, 1000 / base.height)
        const viewport = page.getViewport({ scale })
        const el = canvas.current
        if (!el || cancelled) return
        el.width = Math.round(viewport.width)
        el.height = Math.round(viewport.height)
        await page.render({ canvas: el, viewport }).promise
      } catch {
        if (!cancelled) setFailed(true)
      }
    })()
    return () => {
      cancelled = true
      void task.destroy().catch(() => {})
    }
  }, [pdf])
  if (failed) return <p className="tc-preview-none">미리보기를 그리지 못했어요.</p>
  return <canvas ref={canvas} className="tc-preview-page" aria-label="첫 쪽 미리보기" />
}
