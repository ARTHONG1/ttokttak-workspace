import { defaults, themes, type Options } from './types'

export const presetLimit = 4096
const v1Themes = ['classic', 'soft', 'notes', 'exam', 'mission', 'eco']
const invalid = '학습지 디자인 설정 파일을 확인해 주세요.'
type Appearance = Pick<Options, 'mono' | 'large' | 'roomy' | 'showName'>
export interface Preset extends Appearance {
  version: 2
  name: string
  theme: string
}

function checkName(raw: unknown): string {
  if (
    typeof raw !== 'string' ||
    !raw.trim() ||
    raw.length > 24 ||
    /[<>:\\/]|\p{Cc}|\p{Cf}/u.test(raw)
  )
    throw new Error('디자인 이름은 주소나 경로 없이 1~24자로 입력해 주세요.')
  return raw.trim().normalize('NFC')
}

export function makePreset(name: string, { style, mono, large, roomy, showName }: Options): Preset {
  return {
    version: 2,
    name: checkName(name),
    theme: themes[style].id,
    mono,
    large,
    roomy,
    showName,
  }
}

export function presetOptions({
  theme,
  mono,
  large,
  roomy,
  showName,
}: Preset): Appearance & Pick<Options, 'style'> {
  return { style: themes.findIndex((t) => t.id === theme), mono, large, roomy, showName }
}

function decode(value: unknown): Preset {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(invalid)
  const v = value as Record<string, unknown>
  const keys = Object.keys(v)
  const only = (allowed: string[]) =>
    keys.length === allowed.length && keys.every((key) => allowed.includes(key))
  const name = checkName(v.name)
  if (typeof v.mono !== 'boolean') throw new Error(invalid)
  if (
    v.version === 1 &&
    only(['version', 'name', 'style', 'mono']) &&
    typeof v.style === 'number' &&
    Number.isInteger(v.style)
  ) {
    const style = themes.findIndex((t) => t.id === v1Themes[v.style as number])
    if (style >= 0) return makePreset(name, { ...defaults, style, mono: v.mono })
  }
  if (
    v.version === 2 &&
    only(['version', 'name', 'theme', 'mono', 'large', 'roomy', 'showName']) &&
    typeof v.theme === 'string' &&
    themes.some((t) => t.id === v.theme) &&
    typeof v.large === 'boolean' &&
    typeof v.roomy === 'boolean' &&
    typeof v.showName === 'boolean'
  ) {
    return {
      version: 2,
      name,
      theme: v.theme,
      mono: v.mono,
      large: v.large,
      roomy: v.roomy,
      showName: v.showName,
    }
  }
  throw new Error(invalid)
}

export function parsePreset(text: string): Preset {
  if (new TextEncoder().encode(text).length > presetLimit)
    throw new Error('4KB 이하의 설정 파일만 열 수 있어요.')
  try {
    return decode(JSON.parse(text))
  } catch {
    throw new Error(invalid)
  }
}

export function readPresets(text: string | null): Preset[] {
  const values: unknown = JSON.parse(text ?? '[]')
  if (!Array.isArray(values)) throw new Error(invalid)
  const saved: Preset[] = []
  for (const value of values) {
    try {
      const preset = decode(value)
      if (!saved.some((v) => v.name === preset.name)) saved.push(preset)
      if (saved.length === 30) break
    } catch {
      // A damaged record must not hide the remaining designs.
      continue
    }
  }
  return saved
}

export function registerPreset(saved: Preset[], item: Preset): Preset[] {
  if (saved.some((v) => v.name === item.name))
    throw new Error('이미 등록된 이름이에요. 다른 이름을 입력해 주세요.')
  if (saved.length >= 30) throw new Error('최대 30개까지 등록할 수 있어요.')
  return [...saved, item]
}
