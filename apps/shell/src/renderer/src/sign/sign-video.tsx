import { useState } from 'react'
import type { MouseEvent, ReactElement } from 'react'
import { Modal } from '../special-common'

/** 똑딱서명's introduction video: played in the app, and the same video on YouTube */
export const TTOK_SIGN_VIDEO_URL = 'https://youtu.be/tLxKYB8qInY'
export const TTOK_SIGN_EMBED_URL = 'https://www.youtube.com/embed/tLxKYB8qInY?rel=0'

/** a 똑딱업무 card's video: the YouTube id and the FEATURE_LINKS key the desktop opens it by */
interface FeatureVideo {
  youtubeId: string
  site: 'ttokSignVideo' | 'recordVideo'
  title: string
  testId: string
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

/** the desktop opens YouTube in the browser through the main process; the web edition follows the link */
function openOnYouTube(e: MouseEvent<HTMLAnchorElement>, site: FeatureVideo['site']): void {
  if (document.documentElement.dataset.edition === 'web') return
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
  const embedUrl = 'https://www.youtube.com/embed/' + video.youtubeId + '?rel=0&autoplay=1'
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
        href={'https://youtu.be/' + video.youtubeId}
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
              src={'https://www.youtube.com/embed/' + video.youtubeId + '?rel=0&autoplay=1'}
              title={video.title}
              allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
              referrerPolicy="strict-origin-when-cross-origin"
              allowFullScreen
            />
          </div>
          <div className="sf-video-foot">
            <a
              href={'https://youtu.be/' + video.youtubeId}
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
