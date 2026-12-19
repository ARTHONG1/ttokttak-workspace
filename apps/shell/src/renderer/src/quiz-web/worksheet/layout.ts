import { chosungOf, orderOf, type Question } from '../../quiz-model'
import { palette, frame } from './art'
import { type Options, type Page } from './types'

const family = '"Apple SD Gothic Neo", "Malgun Gothic", sans-serif'
const ink = '#1c2d34'
const escape = (s: string) =>
  s
    .replace(/\p{Cc}/gu, ' ')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
const text = (
  x: number,
  y: number,
  s: string,
  size: number,
  color = ink,
  bold = false,
  center = false,
) =>
  `<text x="${x}" y="${y}" fill="${color}" font-size="${size}" font-weight="${bold ? 700 : 500}" text-anchor="${center ? 'middle' : 'start'}">${escape(s)}</text>`
const box = (x: number, y: number, w: number, h: number, r: number, color: string, fill = 'none') =>
  `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${fill}" stroke="${color}" stroke-width="1.3"/>`
const line = (x: number, y: number, w: number, c: string) =>
  `<path d="M${x} ${y}h${w}" fill="none" stroke="${c}" stroke-width="1.1"/>`
const move = (x: number, y: number, s: string) => `<g transform="translate(${x} ${y})">${s}</g>`
const label = (i: number) => (i < 14 ? `(${'가나다라마바사아자차카타파하'[i]})` : `(${i + 1})`)
const choice = (i: number) => '①②③④⑤⑥⑦⑧⑨⑩'[i] ?? `(${i + 1})`

function measureLines() {
  const ctx =
    typeof document === 'undefined' ? null : document.createElement('canvas').getContext('2d')
  return (value: string, size: number, width: number, bold = false) => {
    if (ctx) ctx.font = `${bold ? 700 : 500} ${size}px ${family}`
    const fits = (s: string) =>
      (ctx ? ctx.measureText(s).width : Array.from(s).length * size) < width - 4
    const lines: string[] = []
    for (const part of value.split(/\r?\n/)) {
      let current = ''
      for (const word of part.split(/(\s+)/u)) {
        if (!word) continue
        if (fits(current + word)) {
          current += word
          continue
        }
        if (current.trim()) {
          lines.push(current.trimEnd())
          current = ''
        }
        if (!word.trim()) continue
        if (fits(word) && word.length < 512) {
          current = word
          continue
        }
        for (const char of word) {
          if (current && !fits(current + char)) {
            lines.push(current)
            current = ''
          }
          current += char
        }
      }
      lines.push(current.trimEnd())
    }
    return lines
  }
}

interface Item {
  id: string
  no: number
  prompt: string
  type: Question['type']
  choices: string[]
  hint: string
  answer: string
  explanation: string
}
function prepare(q: Question, i: number, o: Options): Item {
  const no = i + 1
  const invalid = () => new Error(`${no}번 문제의 지문과 보기, 정답을 확인해 주세요.`)
  if (!q.question?.trim() || !q.answer?.trim()) throw invalid()
  const choices = q.options ?? []
  let answer = q.answer.trim(),
    hint = '',
    type = q.type
  if (type === 'multiple-choice' || type === 'ordering') {
    if (choices.length < 2 || choices.some((v) => !v.trim())) throw invalid()
    if (type === 'multiple-choice') {
      const at = choices.findIndex((v) => v.trim() === answer)
      if (at < 0 || choices.filter((v) => v.trim() === answer).length !== 1) throw invalid()
      answer = choice(at) + ' ' + answer
    } else {
      const seq = orderOf(answer, choices.length)
      if (!seq) throw invalid()
      answer = seq.map((k) => label(k - 1)).join(' → ')
    }
  } else if (type === 'initial-consonant') {
    if (/^[가-힣 ]+$/u.test(answer.normalize('NFC'))) hint = chosungOf(answer.normalize('NFC'))
    else if (o.convertInitials) type = 'short-answer'
    else
      throw new Error(`${no}번은 초성 힌트에 정답이 보일 수 있어요. 단답형 전환을 선택해 주세요.`)
  } else if (type === 'ox') {
    answer = answer.toUpperCase()
    if (!['O', 'X'].includes(answer)) throw invalid()
  } else if (type !== 'short-answer') throw invalid()
  return {
    id: q.id,
    no,
    prompt: q.question.trim(),
    type,
    choices: type === 'ordering' || type === 'multiple-choice' ? choices : [],
    hint,
    answer: o.mode === 'student' ? '' : answer,
    explanation: o.mode === 'teacher' ? (q.explanation?.trim() ?? '') : '',
  }
}

type Row = { body: string; height: number }
type Block = { item: Item; rows: Row[]; height: number }
function makeBlock(
  item: Item,
  o: Options,
  width: number,
  wrap: ReturnType<typeof measureLines>,
  compact: boolean,
): Block {
  const { accent, highlight } = palette(o)
  const font = (compact ? 16 : o.style === 1 ? 19 : 18) + (o.large ? 3 : 0)
  const small = font - 1
  const rows: Row[] = []
  const add = (body: string, height: number) => rows.push({ body, height })
  const paragraph = (s: string, size: number, c: string, bold = false) => {
    for (const row of wrap(s.normalize('NFC'), size, width, bold))
      add(text(0, size, row, size, c, bold), Math.ceil(size * 1.45))
  }
  if (o.mode !== 'quick') {
    paragraph(item.prompt, font, ink, true)
    add('', compact ? 4 : 9)
    if (item.choices.length) {
      const order = item.type === 'ordering'
      const n =
        [4, 2, 1].find(
          (k) =>
            k <= item.choices.length &&
            (!order || k < 4) &&
            item.choices.every((s) => wrap(s, small, width / k - 38).length === 1),
        ) ?? 1
      const cell = width / n
      for (let j = 0; j < item.choices.length; j += n) {
        const texts = item.choices.slice(j, j + n).map((v) => wrap(v, small, cell - 38))
        for (let l = 0; l < Math.max(...texts.map((t) => t.length)); l++) {
          add(
            texts
              .map(
                (t, k) =>
                  (l === 0
                    ? text(
                        k * cell,
                        small,
                        order ? label(k + j) : choice(k + j),
                        small,
                        accent,
                        true,
                      )
                    : '') + text(k * cell + 32, small, t[l] ?? '', small),
              )
              .join(''),
            Math.ceil(small * 1.5),
          )
        }
      }
    }
    if (!item.answer) {
      if (item.type === 'ox')
        add(text(10, font + 2, 'O          /          X', font + 2, accent, true), font + 13)
      if (item.type === 'short-answer') {
        const space = o.roomy ? 55 : 39
        add(
          text(0, space - 8, '답', small, accent, true) + line(32, space - 3, width - 34, accent),
          space + 2,
        )
      }
      if (item.hint || item.type === 'ordering') {
        const chars = item.hint ? Array.from(item.hint) : item.choices.map(() => '')
        const stride = item.hint ? 53 : 82
        let x = 0,
          s = ''
        for (const [k, hint] of chars.entries()) {
          if (x + stride > width) {
            add(s, (item.hint ? small + 52 : 51) + (o.roomy ? 8 : 0))
            x = 0
            s = ''
          }
          if (hint === ' ') {
            x += 14
            continue
          }
          if (hint) s += text(x + 21, small, hint, small, accent, true, true)
          s += box(x, hint ? small + 7 : 6, 42, o.roomy ? 46 : 39, o.style === 1 ? 11 : 4, accent)
          if (!hint && k < chars.length - 1) s += text(x + 60, 32, '→', small, accent, false, true)
          x += stride
        }
        add(s, (item.hint ? small + 52 : 51) + (o.roomy ? 8 : 0))
      }
    }
  }
  if (item.answer) {
    if (o.mode === 'teacher') add('', 5)
    paragraph((o.mode === 'teacher' ? '정답   ' : '') + item.answer, small, highlight, true)
    if (item.explanation) paragraph('해설   ' + item.explanation, Math.max(15, small - 1), ink)
  }
  const height = rows.reduce((h, r) => h + r.height, 0)
  return { item, rows, height }
}

function paint(block: Block, o: Options, w: number, inset: number, pad: number) {
  const { accent, pale } = palette(o),
    style = o.style
  const no = String(block.item.no).padStart(2, '0'),
    h = block.height + 2 * pad
  let art: string
  if (style === 1)
    art =
      box(1, 0, w - 2, h, 19, accent) +
      `<circle cx="29" cy="${pad + 14}" r="19" fill="${pale}" stroke="${accent}"/>` +
      text(29, pad + 20, no, 17, accent, true, true)
  else if (style === 0)
    art =
      box(0, pad - 3, 39, 34, 6, accent, accent) + text(20, pad + 20, no, 16, '#ffffff', true, true)
  else if (style === 4)
    art =
      `<circle cx="20" cy="${pad + 13}" r="19" fill="${pale}" stroke="${accent}"/><path d="M44 ${pad + 19}v-27l18 7-18 8" stroke="${accent}" fill="none" stroke-width="1.5"/>` +
      text(20, pad + 19, no, 16, accent, true, true)
  else art = text(0, pad + 19, no, 17, accent, true)
  if (style === 2)
    art += `<path d="M35 0v${h}" stroke="${o.mono ? '#999999' : '#cb8884'}" fill="none"/>`
  if (style !== 1) art += line(0, h, w, style === 5 ? '#777777' : '#b3c2c3')
  let y = pad
  for (const row of block.rows) {
    art += move(inset, y, row.body)
    y += row.height
  }
  return art
}

interface Draft {
  body: string
  ids: string[]
  top: number
  bottom: number
}
function compose(items: Item[], o: Options, half: boolean) {
  const wrap = measureLines(),
    columns = o.style === 3 ? 2 : 1
  const width = columns === 2 ? 326 : 690
  const inset = [52, 62, 50, 36, 73, 38][o.style]
  const pad = half ? 5 : o.style === 1 ? 15 : 11
  const gap = half ? 4 : o.roomy ? 28 : 15
  const bottom = half ? 510 : 1018
  const pages: Draft[] = []
  let y = 0,
    col = 0
  function newPage() {
    y = half ? 107 : pages.length ? 120 : 244
    col = 0
    pages.push({ body: '', ids: [], top: y, bottom: y })
  }
  function advance() {
    if (col + 1 < columns) {
      col++
      y = pages[pages.length - 1].top
    } else newPage()
  }
  newPage()
  const blocks = items.map((q) =>
    makeBlock(q, o, width - inset - (o.style === 1 ? 16 : 5), wrap, half),
  )
  if (columns === 2) {
    const heights = blocks.map((b) => b.height + 2 * pad + gap)
    const total = heights.reduce((s, h) => s + h, 0)
    let left = 0,
      best = Infinity,
      split = 0
    for (let i = 0; i < heights.length - 1; i++) {
      left += heights[i]
      const right = total - left
      if (Math.max(left, right) <= bottom - y && Math.abs(left - right) < best) {
        split = i + 1
        best = Math.abs(left - right)
      }
    }
    if (split) for (let i = 0; i < split; i++) place(blocks[i])
    if (split) {
      advance()
      blocks.splice(0, split)
    }
  }
  function place(block: Block) {
    const p = pages[pages.length - 1]
    p.body += move(52 + col * 364, y, paint(block, o, width, inset, pad))
    if (p.ids.at(-1) !== block.item.id) p.ids.push(block.item.id)
    p.bottom = Math.max(p.bottom, y + block.height + 2 * pad)
    y += block.height + 2 * pad + gap
  }
  for (const block of blocks) {
    const needed = block.height + 2 * pad
    if (y + needed > bottom && y > pages[pages.length - 1].top) advance()
    if (
      y + needed > bottom &&
      needed <= bottom - 120 &&
      !half &&
      pages.length === 1 &&
      pages[0].ids.length
    )
      newPage()
    if (y + needed <= bottom) {
      place(block)
      continue
    }
    if (half) return null
    let index = 0
    while (index < block.rows.length) {
      const rows: Row[] = []
      let h = 0
      if (index) {
        rows.push({
          height: 26,
          body: text(0, 17, `${block.item.no}번 계속`, 16, palette(o).accent, true),
        })
        h = 26
      }
      const start = index
      while (index < block.rows.length && h + block.rows[index].height + 2 * pad + y <= bottom) {
        const row = block.rows[index++]
        rows.push(row)
        h += row.height
      }
      if (index === start)
        throw new Error(`${block.item.no}번을 배치할 수 없어요. 문항 길이를 확인해 주세요.`)
      place({ ...block, rows, height: h })
      if (index < block.rows.length) advance()
    }
  }
  return pages
}

export function layout(questions: Question[], options: Options): Page[] {
  if (!questions.length) throw new Error('학습지로 만들 문제가 없어요.')
  const o = options.style === 5 ? { ...options, mono: true } : options
  const items = questions.map((q, i) => prepare(q, i, o))
  const copies = o.style === 5 ? compose(items, o, true) : null
  const half = copies?.length === 1
  const drafts = half ? copies : compose(items, o, false)!
  const { accent, pale } = palette(o)
  return drafts.map(({ body, ids, top, bottom }, i) => {
    let content = frame(o, i, drafts.length, items.length, half) + body
    if (o.style === 3) content += `<path d="M397 ${top}V${bottom}" stroke="#8b989f" fill="none"/>`
    if (i === drafts.length - 1 && !half && bottom < 943 && o.mode === 'student') {
      content +=
        box(53, 963, 687, 52, 8, accent, pale) +
        text(69, 995, o.style === 4 ? '탐험 완료' : '스스로 점검', 16, accent, true)
      ;['잘 알아요', '조금 헷갈려요', '다시 볼래요'].forEach((s, k) => {
        const x = 217 + k * 166
        content += box(x, 982, 14, 14, 2, accent) + text(x + 24, 996, s, 15)
      })
    }
    if (half)
      content +=
        `<path d="M44 561.5H750" stroke="#555555" stroke-dasharray="6 5" fill="none"/>` +
        move(0, 561.5, content)
    if (o.mono)
      content = content.replace(
        /(fill|stroke)="(#[0-9a-f]{6})"/gi,
        (_, key: string, hex: string) => {
          const val = Math.round(
            [0.299, 0.587, 0.114].reduce(
              (n, k, i) => n + k * parseInt(hex.slice(i * 2 + 1, i * 2 + 3), 16),
              0,
            ),
          )
            .toString(16)
            .padStart(2, '0')
          return `${key}="#${val.repeat(3)}"`
        },
      )
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="794" height="1123" viewBox="0 0 794 1123" font-family='${family}' xml:space="preserve"><rect x="0" y="0" width="794" height="1123" fill="#ffffff"/>${content}</svg>`
    return { svg, ids, copies: half ? 2 : 1 }
  })
}
