import { describe, expect, it } from 'vitest'
import { frame, palette } from '../src/renderer/src/quiz-web/worksheet/art'
import { defaults, themes } from '../src/renderer/src/quiz-web/worksheet/types'

const sample = {
  ...defaults,
  title: '생각 나누기',
  subject: '국어',
  grade: '4학년',
  showName: true,
}

describe('worksheet frame', () => {
  it.each([...themes.keys()])('distinguishes roles and page headers in style %i', (style) => {
    const options = { ...sample, style }
    const first = frame(options, 0, 3, 17, false)
    for (const label of ['생각 나누기', '국어', '4학년', '이름', '학생용', '1 / 3'])
      expect(first).toContain(label)
    expect(first).not.toMatch(/정답|해설|교사용|채점|과학|물의 순환/)
    expect(frame({ ...options, showName: false }, 0, 3, 17, false)).not.toContain('이름')
    const next = frame(options, 1, 3, 17, false)
    expect(next).toContain('2 / 3')
    expect(next).not.toContain('이름')
    expect(next).toContain(sample.title)
    for (const mode of ['teacher', 'quick'] as const) {
      const key = frame({ ...options, mode }, 0, 3, 17, false)
      expect(key).toContain('교사용')
      expect(key).toContain(mode === 'teacher' ? '정답과 해설' : '빠른 채점표')
      expect(key).toContain('17문항')
      expect(key).not.toMatch(/이름|학생용/)
    }
  })

  it('uses the theme accent and prints only gray ink in mono and economy modes', () => {
    for (const [style, theme] of themes.entries()) {
      expect(palette({ ...sample, style, mono: false }).accent).toBe(theme.accent)
      const opts = { ...sample, style, mono: style !== 5, title: '#deadbe' }
      const svg = frame(opts, 0, 1, 5, false)
      expect(svg).toContain('#deadbe')
      const colors = [...svg.matchAll(/(?:fill|stroke)="(#[^"]+)"/g)].map((match) => match[1])
      for (const color of [...Object.values(palette(opts)), ...colors])
        expect(color).toMatch(/^#([\da-f]{2})\1\1$/i)
    }
  })

  it('keeps grade visible even with a long subject, and avoids repeating the question count', () => {
    const options = { ...sample, subject: '세계사'.repeat(100), style: 5, showName: false }
    expect(frame(options, 0, 1, 17, true)).toContain('4학년')
    expect(frame(options, 0, 1, 17, false).match(/총 17문항/g)).toHaveLength(1)
  })

  it('returns a single half with no cut line or footer text', () => {
    const svg = frame({ ...sample, style: 5 }, 0, 1, 5, true)
    expect(svg.match(/생각 나누기/g)).toHaveLength(1)
    expect(svg).toContain('이름')
    expect(svg).toContain('519')
    expect(svg).not.toMatch(/자르는 선|1 \/ 1|561|1045/)
    expect(frame({ ...sample, style: 5, mode: 'quick' }, 0, 1, 5, true)).toContain('빠른 채점표')
  })

  it('escapes all metadata and bounds long labels without splitting surrogate pairs', () => {
    const svg = frame(
      { ...sample, title: '<script>&\u0000', subject: '"<&', grade: "'&" },
      0,
      1,
      1,
      false,
    )
    expect(svg).toContain('&lt;script&gt;&amp;')
    expect(svg).toContain('&quot;&lt;&amp;')
    expect(svg).toContain('&apos;&amp;')
    expect(svg).not.toContain('\u0000')
    const long = '🌳가'.repeat(200)
    for (const style of themes.keys()) {
      const art = frame(
        { ...sample, style, title: long, subject: long, grade: long },
        0,
        1,
        1,
        style === 5,
      )
      expect(art).toContain('…')
      expect(art).not.toMatch(/[\ud800-\udfff]|가(?:🌳가){40}|NaN|undefined/u)
      expect(art).not.toMatch(/<(?!\/?(?:g|path|circle|rect|text)\b)|href=|url\(/)
    }
  })
})
