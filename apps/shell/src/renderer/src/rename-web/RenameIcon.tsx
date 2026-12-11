import type { ReactElement } from 'react'

/** 똑딱파일명: a file with a name tag being rewritten */
export function RenameIcon({ size = 24 }: { size?: number }): ReactElement {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="M6 3h8l4 4v6"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M6 3v18h6M14 3v4h4"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path d="M9 11h5M9 14.5h3" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
      <path
        d="M15 21l.6-2.6 4.6-4.6a1.4 1.4 0 0 1 2 2l-4.6 4.6L15 21z"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinejoin="round"
      />
    </svg>
  )
}
