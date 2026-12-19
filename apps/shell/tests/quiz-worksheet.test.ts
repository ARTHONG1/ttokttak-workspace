import { describe, it, expect } from 'vitest'
import { layout } from '../src/renderer/src/quiz-web/worksheet/layout'
import { defaults, themes } from '../src/renderer/src/quiz-web/worksheet/types'
import type { Question } from '../src/renderer/src/quiz-model'
const quiz: Question[] = Array.from({ length: 30 }, (_, i) => ({
  id: `id${i}`,
  type: 'multiple-choice',
  question: `No${i} ` + '다음 중 옳은 것은 무엇입니까? '.repeat(i < 4 ? 7 : 1),
  options: ['하나', '둘', '셋', '넷'].map((t) => t + ' 매우 긴 보기입니다.'.repeat(i < 4 ? 6 : 1)),
  answer: '둘' + ' 매우 긴 보기입니다.'.repeat(i < 4 ? 6 : 1),
  explanation: 'SECRET',
}))
describe('quiz web worksheet', () => {
  it('preserves all questions in reading order even after long choices', () => {
    expect(themes).toHaveLength(6)
    for (const style of themes.keys())
      for (const mode of ['student', 'teacher', 'quick'] as const) {
        const pages = layout(quiz, { ...defaults, style, mode })
        expect(pages.flatMap((p) => p.ids)).toEqual(quiz.map((q) => q.id))
        const text = pages.map((p) => p.svg).join('')
        expect(text.includes('SECRET')).toBe(mode === 'teacher')
        if (mode !== 'quick') for (const i of quiz.keys()) expect(text).toContain(`No${i} `)
      }
  })
  it('avoids leaking translated answers and escapes untrusted text', () => {
    const q: Question = {
      type: 'initial-consonant',
      question: '<script>&',
      answer: 'water',
      id: 'w',
      options: ['water'],
    }
    expect(() => layout([q], defaults)).toThrow()
    const p = layout([q], { ...defaults, convertInitials: true, style: 5 })[0]
    expect(p.copies).toBe(2)
    expect(p.svg).toContain('&lt;script&gt;&amp;')
    expect(p.svg).not.toContain('water')
  })
  it('rejects invalid ordering and keeps order labels on teacher output', () => {
    const q: Question = {
      type: 'ordering',
      id: 'x',
      question: '순서',
      answer: '2,1',
      options: ['A', 'B'],
    }
    expect(layout([q], { ...defaults, mode: 'teacher' })[0].svg).toContain('(나) → (가)')
    expect(() => layout([{ ...q, answer: '2,2' }], defaults)).toThrow()
  })
  it('splits long passages and explanations without dropping text', () => {
    const pages = layout(
      [
        {
          id: 'x',
          type: 'short-answer',
          question: 'LONG '.repeat(500) + 'END',
          answer: 'A',
          explanation: 'MORE '.repeat(700) + 'DONE',
        },
      ],
      { ...defaults, mode: 'teacher', style: 3 },
    )
    const s = pages.map((p) => p.svg).join('')
    expect(s.match(/LONG/g)).toHaveLength(500)
    expect(s.match(/MORE/g)).toHaveLength(700)
    expect(s).toContain('DONE')
  })
})
