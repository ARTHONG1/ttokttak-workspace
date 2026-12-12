import { BATCH, aiPayload, type AiExample } from './rename-ai'
import {
  applyOps,
  maskStem,
  newMaskTable,
  resolveDuplicates,
  safeName,
  sanitizeStem,
  splitName,
  unmaskStem,
  type AiPlan,
} from './rename-core'

export interface Row {
  id: string
  file: File
  stem: string
  ext: string
  planned: string | null
  manual: string | null
  excluded: boolean
}
export interface ExampleSlot {
  rowId: string | null
  to: string
}

/** Reserve all explicit selections before assigning defaults to empty slots. */
export function bindExamples(slots: ExampleSlot[], included: Row[]) {
  const byId = new Map(included.map((r) => [r.id, r]))
  const used = new Set<string>()
  const pinned = slots.map(({ rowId }) => {
    if (!rowId || !byId.has(rowId) || used.has(rowId)) return undefined
    used.add(rowId)
    return byId.get(rowId)
  })
  const picks = [
    included[0],
    included[Math.floor(included.length / 2)],
    included.at(-1),
    ...included,
  ]
  return slots.map((slot, i) => {
    if (pinned[i]) return { slot, row: pinned[i] }
    const row = picks.find((r) => r && !used.has(r.id))
    if (row) used.add(row.id)
    return { slot: { rowId: null, to: '' }, row }
  })
}

export function prepare(
  included: Row[],
  instruction: string,
  examples: Array<AiExample & { id: string }>,
) {
  const table = newMaskTable()
  const payloads = []
  for (let i = 0; i < included.length; i += BATCH) {
    payloads.push(aiPayload(instruction, included.slice(i, i + BATCH), table, examples))
  }
  return { table, payloads, examples, instruction }
}

function usable(text: string) {
  return /[^.\s]/.test(text) && !/[\ud800-\udfff]/u.test(text)
}

/** Use only this row's masked input when applying a plan or restoring tokens. */
export function applyAnswers(
  rows: Row[],
  work: ReturnType<typeof prepare>,
  answers: (AiPlan | null)[],
): Row[] {
  const results = new Map<string, string>()
  const byId = new Map(rows.map((r) => [r.id, r]))
  work.payloads.forEach(({ names }, batch) => {
    const answer = answers[batch]
    if (!answer) return
    const mapped = new Map<string, string>()
    if (answer.mode === 'mapping') {
      for (const { id, stem } of answer.items) {
        if (!names.some((row) => row.id === id)) return
        mapped.set(id, mapped.has(id) ? '' : stem)
      }
    }
    names.forEach(({ id, stem }, index) => {
      const row = byId.get(id)
      if (
        !row ||
        /<(전화|주민|번호|이메일)/.test(row.stem) ||
        maskStem(row.stem, work.table) !== stem
      )
        return
      const raw =
        answer.mode === 'mapping'
          ? mapped.get(id)
          : applyOps(stem, answer.operations, batch * BATCH + index)
      if (!raw || !usable(raw)) return
      const owned: string[] = stem.match(/<[^<>]+>/g) ?? []
      for (const token of raw.match(/<[^<>]+>/g) ?? []) {
        const pos = owned.indexOf(token)
        if (pos < 0 || !work.table.byToken.has(token)) return
        owned.splice(pos, 1)
      }
      const value = unmaskStem(raw, work.table)
      if (/[<>]/.test(value) || /(?:전화|주민|번호|이메일)\d+/.test(value)) return
      const suffix = splitName(value.trim()).ext.toLowerCase()
      if (
        suffix &&
        (suffix === row.ext.toLowerCase() ||
          /^\.(pdf|hwp[x]?|docx?|xlsx?|pptx?|csv|txt|zip|exe|jpg|png)$/i.test(suffix)) &&
        !row.stem.endsWith(suffix)
      )
        return
      results.set(id, value)
    })
  })
  for (const { id, to } of work.examples) {
    if (!work.instruction.trim() || !results.has(id)) results.set(id, to)
  }
  return rows.map((row) => ({
    ...row,
    planned: row.excluded ? null : (results.get(row.id) ?? null),
  }))
}

export function finalNames(included: Row[]) {
  const stems = included.map((row) => {
    const value = row.manual ?? row.planned ?? ''
    if (
      row.manual !== null &&
      row.ext &&
      value !== row.stem &&
      value.trim().toLowerCase().endsWith(row.ext.toLowerCase())
    )
      return value.trim().slice(0, -row.ext.length)
    return value
  })
  const wanted = stems.map((stem, i) => sanitizeStem(stem) + included[i].ext)
  const { names, renamed } = resolveDuplicates(wanted)
  return new Map(
    included.map((row, i) => {
      const name = names[i]
      const review = !usable(stems[i]) || !safeName(name) || splitName(name).ext !== row.ext
      const adjusted = stems[i] + row.ext !== wanted[i] || (!renamed[i] && name !== wanted[i])
      return [row.id, { name, review, adjusted, numbered: renamed[i] }]
    }),
  )
}
