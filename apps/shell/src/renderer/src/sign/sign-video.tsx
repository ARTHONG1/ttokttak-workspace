import type { Lang } from '@genoffice/i18n'
import { useState } from 'react'
import type { MouseEvent, ReactElement } from 'react'
import { Modal } from '../special-common'

/** 똑딱서명's introduction video: played in the app, and the same video on YouTube */
export const TTOK_SIGN_VIDEO_URL = 'https://youtu.be/tLxKYB8qInY'
export const TTOK_SIGN_EMBED_URL = 'https://www.youtube.com/embed/tLxKYB8qInY?rel=0'

/** a 똑딱업무 card's video: the YouTube id and the FEATURE_LINKS key the desktop opens it by */
interface FeatureVideo {
  youtubeId: string
  site: 'ttokSignVideo' | 'recordVideo' | 'pumuiVideo' | 'recordDesktopVideo' | null
  title: string
  testId: string
  /** where playback starts, in seconds (the shared link's t=) */
  start?: number
}

const SIGN_VIDEO: FeatureVideo = {
  youtubeId: 'tLxKYB8qInY',
  site: 'ttokSignVideo',
  title: '똑딱서명 소개 영상',
  testId: 'sign-video',
}

/** 생기부's introduction video (the 똑딱생기부 how-to), on its 똑딱업무 card */
export const RECORD_VIDEO: FeatureVideo = {
  youtubeId: 'Yfx4MP6UrtA',
  site: 'recordVideo',
  title: '생기부 사용법 동영상',
  testId: 'record-video',
}

/** 똑딱품의's how-to video, on its 똑딱업무 card */
export const PUMUI_VIDEO: FeatureVideo = {
  youtubeId: 'gqiAytNKI_0',
  site: 'pumuiVideo',
  title: '똑딱품의 사용법 영상',
  testId: 'pumui-video',
}

/** 똑딱생기부 데스크탑's introduction video, on its 똑딱업무 card (the shared link starts at 2s) */
export const RECORD_DESKTOP_VIDEO: FeatureVideo = {
  youtubeId: 'EBLx24pIP-k',
  site: 'recordDesktopVideo',
  title: '똑딱생기부 데스크탑 소개 영상',
  testId: 'record-desktop-video',
  start: 2,
}

const renameTutorial = {
  ko: '사용법 영상',
  en: 'Video tutorial',
  zh: '使用教程视频',
  'zh-TW': '操作教學影片',
  ja: '使い方動画',
  fr: 'Tutoriel vidéo',
  de: 'Videoanleitung',
  es: 'Vídeo tutorial',
  th: 'วิดีโอสอนใช้งาน',
  id: 'Video panduan',
  ru: 'Видеоинструкция',
  ar: 'فيديو تعليمي',
  pt: 'Vídeo explicativo',
  it: 'Guida video',
  pl: 'Poradnik wideo',
  cs: 'Videonávod',
  nl: 'Video-uitleg',
  ms: 'Video panduan penggunaan',
  he: 'סרטון הדרכה',
  hi: 'वीडियो गाइड',
  vi: 'Video hướng dẫn',
} satisfies Record<Lang, string>

// Rename is web-only and needs no desktop link handler.
export function renameVideo(lang: Lang): FeatureVideo & { label: string } {
  return {
    youtubeId: 'BZJ1anI9qkc',
    site: null,
    title: `똑딱파일명 ${renameTutorial[lang]}`,
    label: renameTutorial[lang],
    testId: 'rename-video',
  }
}

const embedUrlOf = (video: FeatureVideo): string =>
  'https://www.youtube.com/embed/' +
  video.youtubeId +
  '?rel=0&autoplay=1' +
  (video.start ? '&start=' + video.start : '')

const watchUrlOf = (video: FeatureVideo): string =>
  'https://youtu.be/' + video.youtubeId + (video.start ? '?t=' + video.start : '')

/** the desktop opens YouTube in the browser through the main process; the web edition follows the link */
function openOnYouTube(e: MouseEvent<HTMLAnchorElement>, site: FeatureVideo['site']): void {
  if (!site || document.documentElement.dataset.edition === 'web') return
  if (typeof window.aiOffice?.openFeatureLink === 'function') {
    e.preventDefault()
    void window.aiOffice.openFeatureLink(site)
  }
}

function PlayIcon(): ReactElement {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="8" cy="8" r="7.2" fill="currentColor" />
      <path d="M6.4 5.2v5.6L10.9 8z" fill="var(--sf-card)" />
    </svg>
  )
}

/** Load the player only after a deliberate click, keeping the card preview lightweight. */
export function FeatureVideoPreview({ video }: { video: FeatureVideo }): ReactElement {
  const [playing, setPlaying] = useState(false)
  const embedUrl = embedUrlOf(video)
  return (
    <div className="sf-work-video">
      {playing ? (
        <div className="sf-work-player" data-testid={video.testId + '-player'}>
          <iframe
            src={embedUrl}
            title={video.title}
            onLoad={(event) => event.currentTarget.focus()}
            allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
            referrerPolicy="strict-origin-when-cross-origin"
            allowFullScreen
          />
        </div>
      ) : (
        <button
          type="button"
          className="sf-work-video-preview"
          data-testid={video.testId + '-card'}
          aria-label={video.title + ' 재생'}
          onClick={() => setPlaying(true)}
        >
          <img
            src={'https://i.ytimg.com/vi/' + video.youtubeId + '/hqdefault.jpg'}
            alt=""
            loading="lazy"
          />
          <span className="sf-work-play">
            <PlayIcon />
          </span>
          <span className="sf-work-video-label">{video.title}</span>
        </button>
      )}
      <a
        href={watchUrlOf(video)}
        target="_blank"
        rel="noopener noreferrer"
        className="sf-work-youtube"
        onClick={(e) => openOnYouTube(e, video.site)}
      >
        유튜브에서 보기 ↗
      </a>
    </div>
  )
}

export function SignVideoPreview(): ReactElement {
  return <FeatureVideoPreview video={SIGN_VIDEO} />
}

/** a video button; pressing it plays the video in a dialog over the page */
export function FeatureVideoButton({
  video,
  variant,
  label = '소개 영상',
}: {
  video: FeatureVideo
  variant: 'card' | 'page' | 'highlight'
  label?: string
}): ReactElement {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button
        type="button"
        className={'sf-video-btn sf-video-btn-' + variant}
        data-testid={video.testId + '-' + variant}
        onClick={(e) => {
          e.stopPropagation()
          setOpen(true)
        }}
      >
        <PlayIcon />
        {label}
      </button>
      {open && (
        <Modal title={video.title} onClose={() => setOpen(false)} wide>
          <div className="ct-video-wrap" data-testid={video.testId + '-player'}>
            <iframe
              src={embedUrlOf(video)}
              title={video.title}
              allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
              referrerPolicy="strict-origin-when-cross-origin"
              allowFullScreen
            />
          </div>
          <div className="sf-video-foot">
            <a
              href={watchUrlOf(video)}
              target="_blank"
              rel="noopener noreferrer"
              className="ct-video-link"
              onClick={(e) => openOnYouTube(e, video.site)}
            >
              유튜브에서 보기 ↗
            </a>
          </div>
        </Modal>
      )}
    </>
  )
}

export function SignVideoButton({ variant }: { variant: 'card' | 'page' }): ReactElement {
  return <FeatureVideoButton video={SIGN_VIDEO} variant={variant} />
}
