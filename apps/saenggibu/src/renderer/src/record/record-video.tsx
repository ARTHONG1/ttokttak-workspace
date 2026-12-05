import { useState } from 'react'
import type { ReactElement } from 'react'
import { Modal } from '../common'

/** 똑딱생기부's how-to video on YouTube */
const VIDEO_ID = 'Yfx4MP6UrtA'
const VIDEO_TITLE = '똑딱생기부 사용법 동영상'

/** the 사용법 동영상 button at the top of the page; pressing it plays the video in a dialog */
export function RecordVideoButton(): ReactElement {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button
        type="button"
        className="sf-video-btn sf-video-btn-highlight"
        data-testid="record-video-highlight"
        onClick={() => setOpen(true)}
      >
        <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
          <circle cx="8" cy="8" r="7.2" fill="currentColor" />
          <path d="M6.4 5.2v5.6L10.9 8z" fill="var(--sf-card)" />
        </svg>
        사용법 동영상
      </button>
      {open && (
        <Modal title={VIDEO_TITLE} onClose={() => setOpen(false)} wide>
          <div className="ct-video-wrap" data-testid="record-video-player">
            <iframe
              src={'https://www.youtube.com/embed/' + VIDEO_ID + '?rel=0&autoplay=1'}
              title={VIDEO_TITLE}
              allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
              referrerPolicy="strict-origin-when-cross-origin"
              allowFullScreen
            />
          </div>
          <div className="sf-video-foot">
            <a
              href={'https://youtu.be/' + VIDEO_ID}
              target="_blank"
              rel="noopener noreferrer"
              className="ct-video-link"
            >
              유튜브에서 보기 ↗
            </a>
          </div>
        </Modal>
      )}
    </>
  )
}
