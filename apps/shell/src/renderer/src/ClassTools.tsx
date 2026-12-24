import { useState } from 'react'
import type { ReactElement } from 'react'
import { normalizeLang } from '@genoffice/i18n'
import { acePlanStrings } from './i18n/strings-ace-plan'
import { raceRunStrings } from './i18n/strings-race-run'
import { Back, Modal } from './special-common'
import './special-features.css'

/**
 * 똑딱수업: classroom activity tools opened from the home screen (desktop and web).
 * ACE Plan and Race Run are web-only and open directly in the browser.
 */

export const ACE_CANVAS_TITLE = 'ACE 명화'
export const ACE_CANVAS_SUBTITLE = '나도 미술가, AI와 함께하는 명화 따라잡기!'
export const ACE_CANVAS_SUMMARY =
  '그림을 관찰하고 생각을 글로 표현하며 AI와 함께 작품을 완성하는 참여형 미술 수업 앱이에요.'
export const ACE_CANVAS_DESCRIPTION =
  '「나도 미술가, AI와 함께하는 명화 따라잡기!」는 그림을 관찰하고 생각을 글로 표현하며 AI와 함께 작품을 완성하는 참여형 미술 수업 앱입니다. 선생님이 명화나 창작 주제를 정해 수업을 열면, 학생들은 QR 코드나 방 코드로 접속해 닉네임만으로 참여합니다. 명화 모드에서는 작품의 색과 구도, 분위기를 자세히 묘사하고, 주제 모드에서는 주어진 주제에 어울리는 장면을 상상해 글로 설명합니다. 이후 친구들의 설명을 읽고 투표하며, 주제 모드에서는 AI 심사 점수도 함께 반영해 순위를 정합니다. 선생님은 선정된 설명을 AI 그림으로 만들어 학생들과 함께 감상하고 비교할 수 있습니다. 관찰에서 글쓰기, 투표와 작품 감상으로 이어지는 활동을 통해 학생들은 자신의 생각을 구체적으로 표현하고 서로 다른 시선을 발견합니다.'
export const ACE_CANVAS_VIDEO_ID = '1wl_L17E8R4'
export const ACE_CANVAS_VIDEO_URL = 'https://youtu.be/1wl_L17E8R4'
export const ACE_CANVAS_EMBED_URL = 'https://www.youtube.com/embed/1wl_L17E8R4?rel=0'
export const ACE_CANVAS_APP_URL =
  'https://ace-canvas--project-0c1d3dab-8644-4690-9e4.asia-east1.hosted.app/'

type ClassLinkSite = 'aceCanvas' | 'aceCanvasVideo' | 'banjjak' | 'banjjakVideo'

interface ClassTool {
  /** the data-testid stem of its card */
  id: string
  title: string
  subtitle: string
  summary: string
  /** the 설명 dialog: its paragraphs, then its feature list */
  description: readonly string[]
  features?: readonly string[]
  closing?: string
  badge: string
  tags: readonly string[]
  appUrl: string
  appSite?: ClassLinkSite
  videoUrl: string
  videoSite?: ClassLinkSite
  videoLabel?: string
  embedUrl: string
  videoTitle: string
  icon: () => ReactElement
}

export const BANJJAK_TITLE = '반짝 은하'
export const BANJJAK_SUBTITLE =
  '나의 이야기가 별이 되고, 친구들의 별이 모여 우리 반만의 은하가 됩니다.'
export const BANJJAK_APP_URL = 'https://banjjak.banjjak-skdl3965.workers.dev/'
export const BANJJAK_VIDEO_URL = 'https://www.youtube.com/watch?v=3jqIJk5MGoo&t=1s'

const CLASS_TOOLS: readonly ClassTool[] = [
  {
    id: 'ace-canvas',
    title: ACE_CANVAS_TITLE,
    subtitle: ACE_CANVAS_SUBTITLE,
    summary: ACE_CANVAS_SUMMARY,
    description: [ACE_CANVAS_DESCRIPTION],
    badge: '참여형 미술 수업',
    tags: ['명화 관찰·묘사', 'QR·방 코드 참여', '투표·AI 심사', 'AI 그림 생성'],
    appUrl: ACE_CANVAS_APP_URL,
    appSite: 'aceCanvas',
    videoUrl: ACE_CANVAS_VIDEO_URL,
    videoSite: 'aceCanvasVideo',
    embedUrl: ACE_CANVAS_EMBED_URL,
    videoTitle: 'ACE 명화 — 나도 미술가, AI와 함께하는 명화 따라잡기 설명 영상',
    icon: PaletteIcon,
  },
  {
    id: 'banjjak',
    title: BANJJAK_TITLE,
    subtitle: BANJJAK_SUBTITLE,
    summary:
      '학생들이 자신을 소개하는 별을 만들고, 친구들의 별을 탐색하며 서로의 장점을 발견하는 참여형 디지털 수업 웹앱이에요.',
    description: [
      '학생들이 자신을 소개하는 별을 만들고, 친구들의 별을 탐색하며 서로의 장점을 발견하는 참여형 디지털 수업 웹앱이에요.',
      '선생님이 은하를 만들면 학생들은 QR코드로 간편하게 참여할 수 있어요. 자신의 개성과 생각을 담아 별을 꾸미고, 친구에게 하트와 따뜻한 응원 메시지를 남기며 함께 빛나는 은하를 완성합니다.',
    ],
    features: [
      '🏷️ QR코드로 간편하게 수업 참여',
      '⭐ 나만의 별 만들기 · 자기소개',
      '💚 친구의 장점 발견 · 하트와 응원',
      '🌌 3D 우주에서 우리 반 은하 감상',
      '📸 결과 공유 · 은하 포스터 · QR 저장',
    ],
    closing: '우리 모두가 특별한 별! 함께 빛나는 우리 반 은하를 만들어 보세요. ✨',
    badge: '참여형 관계 형성 수업',
    tags: ['QR코드 참여', '나만의 별·자기소개', '하트와 응원', '3D 우리 반 은하'],
    appUrl: BANJJAK_APP_URL,
    appSite: 'banjjak',
    videoUrl: BANJJAK_VIDEO_URL,
    videoSite: 'banjjakVideo',
    embedUrl: 'https://www.youtube.com/embed/3jqIJk5MGoo?start=1&rel=0',
    videoTitle: '반짝 은하 사용 설명 영상',
    icon: StarIcon,
  },
]

function acePlan(): ClassTool {
  const lang = normalizeLang(document.documentElement.lang || 'ko')
  const copy = acePlanStrings[lang]
  const title = lang === 'ko' ? 'ACE 플랜' : 'ACE Plan'
  const videoId = 'y4rg7b0FZmY'
  return {
    id: 'ace-plan',
    title,
    subtitle: copy.subtitle,
    summary: copy.summary,
    description: [copy.solo, copy.pair, copy.group],
    badge: copy.badge,
    tags:
      lang === 'ko'
        ? ['2~19단 연습', '숫자 야구', '오목·체스', '3~8인 모둠 게임']
        : ['3D', '× 2–19', '1:1', '3–8'],
    appUrl: 'https://arthong1.github.io/rabbit-heaven/',
    videoUrl: `https://youtu.be/${videoId}`,
    embedUrl: `https://www.youtube.com/embed/${videoId}?rel=0`,
    videoTitle: `${title} — ${copy.video}`,
    videoLabel: copy.video,
    icon: RabbitIcon,
  }
}

function raceRun(): ClassTool {
  const lang = normalizeLang(document.documentElement.lang || 'ko')
  const copy = raceRunStrings[lang]
  const title = lang === 'ko' ? '흔들흔들 레이스런' : 'Shaking Run'
  const videoId = '_Thb8HppruA'
  return {
    id: 'race-run',
    title,
    subtitle: copy.subtitle,
    summary: copy.summary,
    description: [copy.start, copy.play],
    badge: copy.badge,
    tags:
      lang === 'ko'
        ? ['흔들기', '수학 연산', '한글 타자', '개인전·팀전', '아이템전']
        : ['QR', '1–6', '한글'],
    appUrl: 'https://arthong1.github.io/shakingrun/',
    videoUrl: `https://youtu.be/${videoId}`,
    embedUrl: `https://www.youtube.com/embed/${videoId}?rel=0`,
    videoTitle: `${title} — ${copy.video}`,
    videoLabel: copy.video,
    icon: RaceFlagIcon,
  }
}

function RaceFlagIcon(): ReactElement {
  return (
    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="M4 21V4h16l-4 5 4 5H4"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path d="M4 4h4v5H4zm4 5h4v5H8zm4-5h4v5h-4z" fill="currentColor" />
    </svg>
  )
}

function RabbitIcon(): ReactElement {
  return (
    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="M7 10C2 0 9-2 11 9h2c2-11 9-9 4 1 6 4 4 12-5 12s-11-8-5-12Z"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinejoin="round"
      />
      <circle cx="9" cy="14.5" r="1" fill="currentColor" />
      <circle cx="15" cy="14.5" r="1" fill="currentColor" />
      <path d="M11 17q1 1.5 2 0" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  )
}

const PLANNED = [
  { title: '수업 활동지', sub: '학습 목표에 맞춘 활동지와 정리 학습지' },
  { title: '모둠 활동', sub: '모둠 나누기, 역할 정하기, 발표 순서' },
  { title: '형성 평가', sub: '수업 끝에 바로 보는 짧은 확인 문제' },
]

function PaletteIcon(): ReactElement {
  return (
    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="M12 3.5a8.5 8.5 0 0 0-8.5 8.5c0 4.7 3.8 8.5 8.5 8.5h1.4a2.4 2.4 0 0 0 2.4-2.4c0-.6-.2-1.2-.6-1.6-.4-.4-.6-.9-.6-1.5 0-1.3 1.1-2.4 2.4-2.4h1.1A2.4 2.4 0 0 0 20.5 10c0-3.6-3.8-6.5-8.5-6.5Z"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinejoin="round"
      />
      <circle cx="8.2" cy="9.5" r="1.2" fill="currentColor" />
      <circle cx="12" cy="7.8" r="1.2" fill="currentColor" />
      <circle cx="15.6" cy="9.6" r="1.2" fill="currentColor" />
      <circle cx="8.6" cy="13.6" r="1.2" fill="currentColor" />
    </svg>
  )
}

function StarIcon(): ReactElement {
  return (
    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="m12 3.6 2.5 5.1 5.6.8-4 3.9.9 5.6-5-2.6-5 2.6.9-5.6-4-3.9 5.6-.8L12 3.6Z"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinejoin="round"
      />
    </svg>
  )
}

function ExternalArrow(): ReactElement {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M5 11 11 5M6 5h5v5"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

function openClassLink(e: React.MouseEvent<HTMLAnchorElement>, site?: ClassLinkSite): void {
  if (!site || document.documentElement.dataset.edition === 'web') return
  if (typeof window.aiOffice?.openFeatureLink === 'function') {
    e.preventDefault()
    void window.aiOffice.openFeatureLink(site)
  }
}

export function ClassTools({
  variant,
  onExit,
  onWork,
}: {
  variant: 'desktop' | 'web'
  /** web only: back to the trial home */
  onExit?: () => void
  /** over to 똑딱업무, whose tools work today */
  onWork?: () => void
}): ReactElement {
  const [described, setDescribed] = useState<ClassTool | null>(null)
  const tools = variant === 'web' ? [...CLASS_TOOLS, acePlan(), raceRun()] : CLASS_TOOLS

  return (
    <div className={'sf sf-' + variant} data-testid="class-tools">
      {onExit && (
        <div className="sf-page-bar">
          <Back onClick={onExit} label="처음 화면" />
        </div>
      )}
      <div className="sf-list">
        <header className="sf-head ct-head">
          <div>
            <span className="sf-eyebrow ct-eyebrow">똑딱수업</span>
            <h1>수업 시간에 바로 쓰는 도구</h1>
            <p>
              {variant === 'web'
                ? '그림을 글로 표현하고 우리 반 은하를 만들어 보세요. 친구와 수학 게임이나 설원 레이스도 즐길 수 있어요.'
                : '선생님이 열고 학생들이 QR·방 코드로 참여하는 수업 도구예요. 도구는 계속 늘어납니다.'}
            </p>
          </div>
          {onWork && (
            <button type="button" className="ct-work" data-testid="class-to-work" onClick={onWork}>
              똑딱업무 둘러보기
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <path
                  d="M3 8h9.5M8.5 4l4 4-4 4"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </button>
          )}
        </header>

        {tools.map((tool) => (
          <article
            key={tool.id}
            className="sf-card ct-feature-card"
            data-testid={'class-tool-' + tool.id}
            aria-label={tool.title}
          >
            <div className="ct-feature-body">
              <div className="ct-feature-top">
                <span className="sf-card-icon ct-feature-icon">
                  <tool.icon />
                </span>
                <span className="ct-badge">{tool.badge}</span>
              </div>
              <h2 className="ct-feature-title">{tool.title}</h2>
              <p className="ct-feature-sub">{tool.subtitle}</p>
              <p className="ct-feature-sum">{tool.summary}</p>
              <div className="sf-tags ct-feature-tags">
                {tool.tags.map((tag) => (
                  <span key={tag} className="sf-tag">
                    {tag}
                  </span>
                ))}
              </div>
              <div className="ct-feature-actions">
                <a
                  href={tool.appUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="ct-btn-primary"
                  data-testid={'class-tool-' + tool.id + '-open'}
                  onClick={(e) => openClassLink(e, tool.appSite)}
                >
                  바로가기
                  <ExternalArrow />
                </a>
                <button
                  type="button"
                  className="ct-btn-secondary"
                  data-testid={'class-tool-' + tool.id + '-desc'}
                  onClick={() => setDescribed(tool)}
                >
                  설명
                </button>
                <a
                  href={tool.videoUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="ct-video-link"
                  data-testid={'class-tool-' + tool.id + '-video-link'}
                  onClick={(e) => openClassLink(e, tool.videoSite)}
                >
                  유튜브에서 영상 보기 ↗
                </a>
              </div>
            </div>

            <div className="ct-video-wrap" data-testid={'class-tool-' + tool.id + '-video'}>
              <iframe
                src={tool.embedUrl}
                title={tool.videoTitle}
                allow="accelerometer; autoplay; clipboard-write; compute-pressure; encrypted-media; gyroscope; picture-in-picture; web-share"
                referrerPolicy="strict-origin-when-cross-origin"
                allowFullScreen
              />
            </div>
          </article>
        ))}

        <div className="sf-grid ct-grid">
          {PLANNED.map((p) => (
            <div
              key={p.title}
              className="sf-card sf-card-soon ct-card"
              aria-label={p.title + ' 준비 중'}
            >
              <span className="ct-soon">준비 중</span>
              <span className="sf-card-title">{p.title}</span>
              <span className="sf-card-sum">{p.sub}</span>
            </div>
          ))}
        </div>
      </div>

      {described && (
        <Modal title={described.title + ' 상세 소개'} onClose={() => setDescribed(null)} wide>
          <div className="ct-desc-modal" data-testid={'class-tool-' + described.id + '-modal'}>
            <h3 className="ct-desc-heading">{described.subtitle}</h3>
            {described.description.map((paragraph) => (
              <p key={paragraph} className="ct-desc-paragraph">
                {paragraph}
              </p>
            ))}
            {described.features && (
              <>
                <h4 className="ct-desc-subheading">✨ 주요 기능</h4>
                <ul className="ct-desc-list">
                  {described.features.map((feature) => (
                    <li key={feature}>{feature}</li>
                  ))}
                </ul>
              </>
            )}
            {described.closing && <p className="ct-desc-paragraph">{described.closing}</p>}
            <div className="ct-desc-foot">
              <a
                href={described.videoUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="ct-btn-secondary"
                onClick={(e) => openClassLink(e, described.videoSite)}
              >
                {described.videoLabel ?? '설명 영상 보기'} ↗
              </a>
              <a
                href={described.appUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="ct-btn-primary"
                onClick={(e) => openClassLink(e, described.appSite)}
              >
                {described.title} 바로가기
                <ExternalArrow />
              </a>
            </div>
          </div>
        </Modal>
      )}
    </div>
  )
}
