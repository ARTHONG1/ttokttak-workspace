import { themes, type Options } from './types'

const paper = '#ffffff'
const fonts = 'Apple SD Gothic Neo, Malgun Gothic, sans-serif'
const shades = [
  ['#e2f3ed', '#cd673c'],
  ['#f1eafb', '#c45344'],
  ['#eaf4fc', '#b14845'],
  ['#f0f3f6', '#304969'],
  ['#e0f3f4', '#ac511a'],
  [paper, '#202020'],
]

export function palette(options: Options) {
  const { style, mono } = options
  if (mono && style !== 5) return { accent: '#242424', pale: '#f3f3f3', highlight: '#333333' }
  const [pale, highlight] = shades[style] ?? shades[0]
  return { accent: (themes[style] ?? themes[0]).accent, pale, highlight }
}

type Colors = ReturnType<typeof palette>
const path = (d: string, stroke: string, width = 1.5, fill = 'none', dash = '') =>
  `<path d="${d}" fill="${fill}" stroke="${stroke}" stroke-width="${width}"${dash ? ` stroke-dasharray="${dash}"` : ''}/>`
const rect = (
  x: number,
  y: number,
  w: number,
  h: number,
  rx: number,
  fill: string,
  stroke = 'none',
  width = 1,
) =>
  `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${rx}" fill="${fill}" stroke="${stroke}" stroke-width="${width}"/>`
const group = (transform: string, body: string) => `<g transform="${transform}">${body}</g>`
const rule = (y: number, color: string, width = 1) => path(`M53 ${y}L741 ${y}`, color, width)

function clean(value: string) {
  return value
    .replace(/\s+/gu, ' ')
    .replace(/[^\u0020-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/gu, '')
    .trim()
}

function text(
  x: number,
  y: number,
  label: string,
  size: number,
  fill: string,
  weight: 500 | 700 | 800 = 700,
  anchor: 'start' | 'middle' | 'end' = 'start',
) {
  const value = label
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;')
  return `<text x="${x}" y="${y}" font-family="${fonts}" font-size="${size}" font-weight="${weight}" fill="${fill}" text-anchor="${anchor}">${value}</text>`
}

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' })
const context =
  typeof document === 'undefined' ? null : document.createElement('canvas').getContext('2d')

// Measure before XML escaping. Node can render a conservative preview without a canvas.
function lines(value: string, width: number, size: number, limit = 1) {
  if (context) context.font = `800 ${size}px ${fonts}`
  const fits = (s: string) =>
    (context?.measureText(s).width ?? Array.from(s).length * size * 1.05) <= width - 4
  const result: string[] = []
  const row: string[] = []
  for (const { segment } of graphemes.segment(value)) {
    if (!fits(row.join('') + segment)) {
      if (result.length + 1 === limit || !row.length) {
        while (row.length && !fits(row.join('') + '…')) row.pop()
        return [...result, row.join('').trimEnd() + '…']
      }
      result.push(row.join('').trimEnd())
      row.length = 0
      if (!fits(segment)) return [...result, '…']
    }
    if (row.length || segment !== ' ') row.push(segment)
  }
  return [...result, row.join('')]
}

function heading(
  label: string,
  x: number,
  y: number,
  width: number,
  preferred: number,
  color: string,
  center = false,
) {
  const anchor = center ? 'middle' : 'start'
  for (let size = preferred; size >= 24; size -= 2) {
    const [line] = lines(label, width, size)
    if (line === label) return text(x, y, line, size, color, 800, anchor)
  }
  const rows = lines(label, width, 21, 2)
  return rows.map((line, i) => text(x, y - 16 + i * 24, line, 21, color, 800, anchor)).join('')
}

function star(x: number, y: number, color: string) {
  return group(
    `translate(${x} ${y})`,
    path('M0 -10Q1 -1 9 0Q1 1 0 10Q-1 1 -9 0Q-1 -1 0 -10Z', color, 1, color),
  )
}

function illustration(style: number, { accent: a, pale, highlight: b }: Colors, mono: boolean) {
  const gold = mono ? '#dfdfdf' : '#ffda8e'
  switch (style) {
    case 0:
      return group(
        'translate(521 54)',
        path('M8 36Q52 25 94 42Q133 25 180 36L180 98Q138 90 94 103Q50 90 8 98Z', a, 2, pale) +
          path('M16 26Q56 17 94 36Q129 17 172 26L172 87Q127 80 94 99Q56 80 16 87Z', a, 2, paper) +
          path(
            'M94 36V99M30 42Q54 39 79 49M30 55Q52 52 79 62M30 68Q54 65 65 70M109 77Q127 68 157 69',
            a,
            2,
          ) +
          path('M122 60L132 40L187 2L198 17L143 55Z', a, 2, gold) +
          path('M122 60L132 40L143 55Z', a, 1.5, paper) +
          path('M174 11L185 26M137 47L179 18', a) +
          star(2, 16, b) +
          star(204, 72, b),
      )
    case 1:
      return group(
        'translate(536 58)',
        star(-15, 28, b) +
          star(163, 78, a) +
          star(132, 4, b) +
          group(
            'translate(69 53) rotate(8)',
            rect(-60, -44, 120, 88, 14, gold, a, 2) +
              rect(-60, -44, 120, 76, 14, paper, a, 2) +
              path('M-52 38H46M-39 -43V31', a, 2) +
              `<circle cx="-13" cy="-12" r="4" fill="${a}"/><circle cx="29" cy="-12" r="4" fill="${a}"/>` +
              path('M-1 -4Q8 9 17 -4', a, 3) +
              path('M-31 -2H-18M34 -2H47', mono ? '#bbbbbb' : '#ffaca3', 6) +
              path('M17 37V55L25 49L33 55V37', a, 1.5, gold),
          ),
      )
    case 2:
      return group(
        'translate(556 58) rotate(-5)',
        path('M0 63L91 1L179 17L102 88Z', a, 2, pale) +
          path('M0 63L179 17L83 65L102 88L70 60L59 80L53 51Z', a, 2, paper) +
          path('M59 80L83 65M53 51L179 17L70 60', a) +
          path('M-88 63C-50 23 -47 87 -70 82Q-81 70 -16 66', b, 1.6, 'none', '5 5'),
      )
    case 4:
      return group(
        'translate(521 54)',
        star(21, 36, b) +
          star(181, 18, b) +
          path('M0 99L61 47L121 89L157 33L213 99Z', a, 2, mono ? '#d0d0d0' : '#a6d8c8') +
          path('M136 65L157 33L181 61L163 54L154 63L148 56Z', a, 1.5, paper) +
          path('M34 99L103 59L165 99Z', a, 2, paper) +
          path('M103 59V12L144 20L103 36', a, 2, mono ? gold : '#ffab63') +
          path('M83 103Q118 94 100 86Q84 80 103 69', b, 2, 'none', '4 4'),
      )
    default:
      return ''
  }
}

function nameLine(y: number, grade: string, color: string) {
  return (
    text(437, y, grade ? '반' : '학년', 15, color) +
    text(505, y, grade ? '번' : '반', 15, color) +
    (grade ? '' : text(561, y, '번', 15, color)) +
    text(598, y, '이름', 15, color) +
    path(`M398 ${y + 6}L740 ${y + 6}`, color, 1)
  )
}

const roles = {
  student: '학생용 / 학습지',
  teacher: '교사용 / 정답과 해설',
  quick: '교사용 / 빠른 채점표',
}

export function frame(
  options: Options,
  pageIndex: number,
  pageCount: number,
  questionCount: number,
  half: boolean,
): string {
  const { style, mode, showName } = options
  const colors = palette(options)
  const { accent: a, pale, highlight: b } = colors
  const mono = options.mono || style === 5 || half
  const ink = mono ? '#242424' : '#192931'
  const title = clean(options.title) || '학습지'
  const subject = clean(options.subject)
  const grade = clean(options.grade)
  const detail = (width: number, size: number) => {
    if (!subject || !grade) return lines(subject || grade, width, size)[0]
    const room = width - size * 3
    return `${lines(subject, room * 0.61, size)[0]} / ${lines(grade, room * 0.39, size)[0]}`
  }
  const role = roles[mode]
  const count = `총 ${questionCount}문항`
  const page = `${pageIndex + 1} / ${pageCount}`
  const name = mode === 'student' && showName
  if (half) {
    return (
      rule(44, a, 1.8) +
      text(54, 66, lines(title, 334, 21)[0], 21, a, 800) +
      text(54, 87, detail(332, 14), 14, a) +
      text(398, 64, role, 15, a) +
      text(740, 64, count, 14, a, 700, 'end') +
      (name ? nameLine(84, grade, ink) : '') +
      rule(96, a) +
      rule(519, a)
    )
  }
  const foot =
    rule(1045, a, 1.2) +
    text(54, 1070, detail(275, 14), 14, a) +
    text(397, 1070, page, 14, a, 700, 'middle') +
    text(
      740,
      1070,
      mode === 'student' ? '학습지' : mode === 'teacher' ? '교사용 정답지' : '교사용 빠른 채점표',
      14,
      a,
      700,
      'end',
    )
  if (pageIndex !== 0)
    return (
      text(54, 79, lines(title, 410, 24)[0], 24, a, 800) +
      text(740, 78, `${role}   ·   ${page}`, 15, a, 700, 'end') +
      rule(100, a, 1.6) +
      foot
    )

  const meta = detail(365, 16) || themes[style]?.name || '학습지'
  if (style === 3) {
    return (
      rule(53, a, 3) +
      rule(59, a) +
      text(54, 91, subject ? `${lines(subject, 286, 18)[0]} / 단원평가` : '단원평가', 18, a, 800) +
      text(740, 91, role, 16, a, 700, 'end') +
      heading(title, 397, 136, 400, 36, a, true) +
      rect(611, 104, 129, 52, 0, paper, a) +
      (mode === 'student'
        ? text(619, 136, '맞힌 수', 14, a) + text(732, 136, `/ ${questionCount}`, 16, a, 700, 'end')
        : text(676, 137, '정답지', 16, a, 700, 'middle')) +
      rule(158, a, 1.7) +
      text(54, 190, [lines(grade, 190, 16)[0], count].filter(Boolean).join('  |  '), 16, ink) +
      (name ? nameLine(190, grade, ink) : '') +
      rule(208, a) +
      foot
    )
  }
  let header: string
  switch (style) {
    case 1:
      header =
        rect(54, 53, 686, 136, 36, pale, a, 2) +
        path('M93 56L83 43L205 43L199 56Z', a, 1.4, mono ? '#dddddd' : '#ffda8e') +
        text(86, 82, meta, 16, a) +
        heading(title, 85, 131, 397, 40, a) +
        text(86, 168, role, 16, a)
      break
    case 2:
      header =
        rect(53, 54, 180, 29, 2, pale) +
        text(62, 75, '오늘의 노트', 16, a, 800) +
        text(251, 75, role, 15, a) +
        heading(title, 54, 134, 390, 40, ink) +
        path('M54 158Q157 150 247 155L73 165', b, 2) +
        rule(181, a, 1.5)
      break
    case 4:
      header =
        rect(53, 53, 688, 122, 14, pale, a, 1.5) +
        rect(76, 63, 151, 27, 14, a) +
        text(
          151,
          82,
          `미션 탐험대 / ${String(questionCount).padStart(2, '0')}`,
          14,
          paper,
          800,
          'middle',
        ) +
        text(246, 82, role, 15, a) +
        heading(title, 75, 142, 422, 38, a)
      break
    case 5:
      header =
        rule(53, a, 1.8) +
        text(54, 86, meta, 16, a) +
        text(740, 86, role, 16, a, 700, 'end') +
        heading(title, 54, 143, 680, 36, a) +
        rule(173, a)
      break
    default:
      header =
        rect(54, 54, 7, 106, 1, a) +
        text(81, 74, meta, 16, a) +
        heading(title, 79, 123, 412, 41, ink) +
        text(82, 160, role, 15, a) +
        rule(177, a, 2.4)
  }
  const instructions = [
    '문제를 차례로 풀어 보세요.',
    '천천히 읽고 답을 써 봐요.',
    '헷갈리는 문제 옆에 별표를 하세요.',
    '',
    '푼 문제의 깃발에 표시하세요.',
    '문제를 차례로 풀어 보세요.',
  ]
  const note =
    mode === 'student'
      ? instructions[style]
      : mode === 'teacher'
        ? '정답과 설명을 함께 확인하세요.'
        : '문항별 정답을 확인하세요.'
  return (
    header +
    illustration(style, colors, mono) +
    text(55, 216, note || count, 16, a) +
    (name ? nameLine(216, grade, ink) : text(740, 216, count, 15, a, 700, 'end')) +
    foot
  )
}
