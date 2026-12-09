/**
 * Browser-side bridge for the light home page (/ via home-web.html): renders the exact same
 * TrialHome, 똑딱업무 list and 똑딱수업 screens with zero WebSocket or server work space.
 * Only actions that actually need the desktop engine (opening a document, creating one of the
 * 8 new document types, 똑딱퀴즈, 문서 변환, 똑딱정리) hand off to /app.
 */
import type { HomeApi } from '../../../shared/home-api'
import {
  activeOn,
  localDay,
  normalizeNotices,
  uploadedName,
  youtubeId,
  type ShownNotices,
} from '../../../shared/notices'
import { savePendingWebFile } from './pending-file'

const DOCUMENT_ACCEPT =
  '.hwp,.hwpx,.docx,.doc,.xlsx,.xls,.xlsm,.csv,.pptx,.ppt,.pdf,.md,.markdown,.html,.htm,.epub,.xmind,.txt,.odt,.rtf,.png,.jpg,.jpeg,.zip'

const EMPTY_SHOWN: ShownNotices = { popups: [], promos: [] }

export function toShownWebNotices(raw: unknown, today = localDay()): ShownNotices {
  const notices = normalizeNotices(raw)
  const promos = notices.promos
    .filter((promo) => activeOn(promo, today))
    .map((promo) => {
      const yt = promo.mediaType === 'youtube' ? youtubeId(promo.mediaUrl) : null
      const uploaded = promo.mediaType === 'image' ? uploadedName(promo.mediaUrl) : null
      return {
        id: promo.id,
        title: promo.title,
        text: promo.text,
        linkUrl: promo.linkUrl,
        linkLabel: promo.linkLabel,
        imageSrc: yt
          ? 'https://i.ytimg.com/vi/' + yt + '/hqdefault.jpg'
          : uploaded
            ? '/__web/popup-media/' + uploaded
            : null,
        youtubeId: yt,
        videoUrl: promo.mediaType === 'video' ? promo.mediaUrl : null,
      }
    })
  return { popups: [], promos }
}

async function fetchWebNotices(): Promise<ShownNotices> {
  try {
    const res = await fetch('/__web/notices.json', { credentials: 'same-origin' })
    if (!res.ok) return EMPTY_SHOWN
    return toShownWebNotices(await res.json())
  } catch {
    return EMPTY_SHOWN
  }
}

function pickDocument(): Promise<File | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = DOCUMENT_ACCEPT
    input.addEventListener('change', () => resolve(input.files?.[0] ?? null), { once: true })
    input.addEventListener('cancel', () => resolve(null), { once: true })
    input.click()
  })
}

async function openFileInWorkspace(file: File): Promise<void> {
  const saved = await savePendingWebFile(file)
  window.location.assign(saved ? '/app?openPendingFile=1' : '/app')
}

function openNewInWorkspace(ext: string): Promise<void> {
  window.location.assign('/app?new=' + encodeURIComponent(ext))
  return Promise.resolve()
}

export function installHomeWebBridge(): void {
  const bridge = {
    recents: async () => ({ entries: [], total: 0 }),
    notices: fetchWebNotices,
    browse: async () => {
      const file = await pickDocument()
      if (!file) return
      await openFileInWorkspace(file)
    },
    openPath: async () => {
      window.location.assign('/app')
    },
    newHwp: () => openNewInWorkspace('hwp'),
    newDoc: () => openNewInWorkspace('docx'),
    newSheet: () => openNewInWorkspace('xlsx'),
    newSlide: () => openNewInWorkspace('pptx'),
    newPdf: () => openNewInWorkspace('pdf'),
    newMarkdown: () => openNewInWorkspace('md'),
    newHtml: () => openNewInWorkspace('html'),
    newMindmap: () => openNewInWorkspace('xmind'),
    openFeatureLink: async () => {},
  }
  window.aiOffice = bridge as unknown as HomeApi
  window.aiOfficeTabs = {
    onChanged: () => () => {},
  } as unknown as typeof window.aiOfficeTabs

  window.addEventListener('dragover', (event) => {
    if (event.dataTransfer?.types.includes('Files')) event.preventDefault()
  })
  window.addEventListener('drop', (event) => {
    const file = event.dataTransfer?.files?.[0]
    if (!file) return
    event.preventDefault()
    void openFileInWorkspace(file)
  })
}
