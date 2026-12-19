import { describe, expect, it } from 'vitest'
import { defaults, themes } from '../src/renderer/src/quiz-web/worksheet/types'
import {
  parsePreset,
  makePreset,
  presetOptions,
  registerPreset,
  readPresets,
} from '../src/renderer/src/quiz-web/worksheet/settings'

const v1 = { version: 1, name: '수업용', style: 2, mono: true }
const parse = (value: unknown) => parsePreset(JSON.stringify(value))

describe('worksheet designs', () => {
  it('migrates each fixed v1 index to a persistent design ID', () => {
    for (const [style, id] of ['classic', 'soft', 'notes', 'exam', 'mission', 'eco'].entries()) {
      const preset = parse({ ...v1, style })
      expect(preset).toEqual({
        version: 2,
        name: v1.name,
        theme: id,
        mono: true,
        large: false,
        roomy: false,
        showName: true,
      })
      expect(themes[presetOptions(preset).style].id).toBe(id)
    }
  })
  it('round trips only reusable visual preferences, not quiz details or audience', () => {
    const preset = makePreset('  수업용 ', {
      ...defaults,
      style: 3,
      large: true,
      roomy: true,
      showName: false,
      subject: 'private',
      grade: 'private',
      title: 'private',
      mode: 'teacher',
      convertInitials: true,
    })
    expect(parse(preset)).toEqual(preset)
    expect(preset).toEqual({
      version: 2,
      name: '수업용',
      theme: 'exam',
      mono: false,
      large: true,
      roomy: true,
      showName: false,
    })
    expect(presetOptions(preset)).toEqual({
      style: 3,
      large: true,
      roomy: true,
      showName: false,
      mono: false,
    })
  })
  it('rejects unknown fields, versions, non-boolean flags and malformed data', () => {
    for (const value of [
      null,
      [],
      {},
      { ...v1, version: 3 },
      { ...v1, style: 6 },
      { ...v1, style: 1.5 },
      { ...v1, style: '2' },
      { ...v1, mono: 1 },
      { ...v1, mode: 'teacher' },
      { ...parse(v1), theme: 'bogus' },
      { ...parse(v1), large: 0 },
      { ...parse(v1), answer: 'secret' },
      { ...v1, 'mono,name': true, mono: undefined, name: undefined },
    ])
      expect(() => parse(value)).toThrow()
    expect(() => parsePreset('{')).toThrow()
    expect(() => parsePreset(' '.repeat(4097) + JSON.stringify(v1))).toThrow()
    expect(() =>
      parsePreset(JSON.stringify({ ...v1, name: '한'.repeat(24) }).padEnd(4096)),
    ).toThrow()
  })
  it('rejects unsafe, empty or overly long names for imports and local saves', () => {
    for (const name of [
      ' ',
      '가'.repeat(25),
      '<svg>',
      'a\nb',
      'https://a.kr',
      '../a',
      'C:\\dir',
      'javascript:run()',
    ]) {
      expect(() => parse({ ...v1, name })).toThrow()
      expect(() => makePreset(name, defaults)).toThrow()
    }
  })
  it('keeps a maximum of 30 distinct designs, without overwriting an existing name', () => {
    const preset = parse(v1)
    const one = registerPreset([], preset)
    expect(() => registerPreset(one, parse({ ...v1, name: ' 수업용 ' }))).toThrow(/이름/)
    const full = Array.from({ length: 30 }, (_, i) => makePreset(String(i), defaults))
    expect(() => registerPreset(full, preset)).toThrow(/30/)
    expect(
      readPresets(JSON.stringify([null, v1, v1, { ...v1, mode: 'teacher' }, ...full])),
    ).toEqual([preset, ...full.slice(0, 29)])
    expect(readPresets(null)).toEqual([])
    expect(() => readPresets('{}')).toThrow()
  })
})
