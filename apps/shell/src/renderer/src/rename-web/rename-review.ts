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

type Reason = 'restore' | 'missing' | 'school' | 'format' | 'unverified' | 'invalid'

export interface Row {
  position?: number
  reason?: Reason
  locked?: { name: string; numbered: boolean }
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
  retry?: ReadonlySet<string>,
  privacy?: { selected: ReadonlyMap<string, string>; pending: number },
) {
  const table = newMaskTable(privacy?.selected)
  const payloads = []
  const targets = retry ? included.filter((r) => retry.has(r.id) && r.manual === null) : included
  const positions = new Map(included.map((r, i) => [r.id, retry ? (r.position ?? i) : i]))
  for (let i = 0; i < targets.length; i += BATCH) {
    payloads.push(aiPayload(instruction, targets.slice(i, i + BATCH), table, examples))
  }
  const oversized = payloads.find((p) => {
    const values = [
      ...p.names.map((n) => n.stem),
      ...(p.examples ?? []).flatMap((e) => [e.from, e.to]),
      p.format ?? '',
    ]
    return (
      values.some((v) => v.length > 200) ||
      p.instruction.length > 1000 ||
      values.reduce((n, v) => n + v.length, p.instruction.length) > 12000
    )
  })
  const invalid = !!table.invalid || !!oversized
  const longName = oversized?.names.find((n) => n.stem.length > 200)
  const longExample =
    oversized?.examples?.findIndex((e) => e.from.length > 200 || e.to.length > 200) ?? -1
  const problem =
    table.invalidSource ??
    (longName
      ? targets.find((r) => r.id === longName.id)?.stem
      : longExample >= 0
        ? examples[longExample].from
        : oversized
          ? instruction
          : undefined)
  const blocked = invalid || !!privacy?.pending
  return {
    table,
    payloads: blocked ? [] : payloads,
    invalid,
    problem,
    blocked,
    examples,
    instruction,
    positions,
    retry: !!retry,
  }
}

// Only infer a field order when the examples agree on where that field came from.
function fields(text: string) {
  return text.normalize('NFC').split(/([_\s.\-()[\]]+)/)
}
function schoolNames(text: string): string[] {
  return (
    text
      .normalize('NFC')
      .match(
        /[가-힣0-9]+(?:초등학교|중학교|고등학교|대학교|초교|중교|고교|학교|초|중|고)(?=$|[^가-힣0-9])/g,
      ) ?? []
  )
}
function inferRules(examples: AiExample[], instruction: string) {
  const samples = examples.map((e) => ({ source: fields(e.from), target: fields(e.to) }))
  const first = samples[0]?.target ?? []
  const consistent = samples.length >= 2 && samples.every((s) => s.target.length === first.length)
  const requiresSchool =
    (/학교\s*(명|이름)/.test(instruction) && !/제외|삭제|빼|제거/.test(instruction)) ||
    (samples.length >= 2 &&
      examples.every((e) =>
        schoolNames(e.to).some((name) => e.from.normalize('NFC').includes(name)),
      ))
  const borrowed = new Set(
    samples.flatMap((s) =>
      s.target.filter(
        (part, i) =>
          /^[가-힣]{2,4}$/.test(part) &&
          (s.source.includes(part) || samples.some((other) => other.target[i] !== part)) &&
          !instruction.includes(part),
      ),
    ),
  )
  return (stem: string, value: string): Reason | undefined => {
    const source = fields(stem)
    const output = fields(value)
    // Short endings are ambiguous in ordinary words unless a school field is requested.
    const schools = schoolNames(value).filter((name) => requiresSchool || /학교$|교$/.test(name))
    const commonSchool = schools.length > 0 && schools.every((name) => instruction.includes(name))
    if (requiresSchool && !schoolNames(stem).length && !commonSchool) return 'school'
    if (
      schools.some(
        (name) => !stem.normalize('NFC').includes(name) && !instruction.includes(name),
      ) ||
      output.some((part) => borrowed.has(part) && !stem.normalize('NFC').includes(part))
    )
      return 'unverified'
    if (requiresSchool && !schools.length) return 'unverified'
    if (!consistent || first.length < 3) return
    if (output.length !== first.length) return 'format'
    for (const [i, part] of first.entries()) {
      if (samples.every((s) => s.target[i] === part)) {
        if (output[i] !== part) return 'format'
      } else if (i % 2 === 0) {
        const pos = samples[0].source.indexOf(part)
        if (
          pos >= 0 &&
          samples.every((s) => s.source[pos] === s.target[i]) &&
          source[pos] !== output[i]
        )
          return 'format'
      }
    }
  }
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
  const results = new Map<string, { planned: string | null; reason?: Reason }>()
  const validation = newMaskTable(work.table.selected)
  const check = inferRules(work.examples, work.instruction)
  const previous = work.retry ? finalNames(rows.filter((r) => !r.excluded)) : undefined
  const byId = new Map(rows.map((r) => [r.id, r]))
  work.payloads.forEach(({ names }, batch) => {
    const answer = answers[batch]
    for (const { id } of names)
      results.set(id, { planned: null, reason: answer ? 'unverified' : 'missing' })
    if (!answer) return
    const mapped = new Map<string, string | null>()
    if (answer.mode === 'mapping') {
      for (const { id, stem } of answer.items) {
        if (!names.some((row) => row.id === id)) return
        mapped.set(id, mapped.has(id) ? null : stem)
      }
    }
    names.forEach(({ id, stem }) => {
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
          : applyOps(stem, answer.operations, work.positions.get(id)!)
      if (raw === null) return
      if (!raw || !usable(raw)) {
        results.set(id, { planned: null, reason: 'missing' })
        return
      }
      // Compare token multisets before restoring. Literal labels such as 학번20315 are valid afterwards.
      const owned: string[] = stem.match(/<[^<>]+>/g) ?? []
      const plain = raw.replace(/<[^<>]+>/g, ' ')
      if (owned.length) results.set(id, { planned: null, reason: 'restore' })
      for (const token of raw.match(/<[^<>]+>/g) ?? []) {
        const pos = owned.indexOf(token)
        if (pos < 0 || !work.table.byToken.has(token)) return
        owned.splice(pos, 1)
      }
      if (
        owned.length ||
        /[<>@]|(?:전화|주민|번호|이메일|이름|학번|학교|직접)\d+/.test(plain) ||
        maskStem(plain, validation) !== plain.normalize('NFC')
      )
        return
      const value = unmaskStem(raw, work.table)
      if (raw.includes('<') && sanitizeStem(value) !== value.normalize('NFC')) return
      const suffix = splitName(value.trim()).ext.toLowerCase()
      if (
        suffix &&
        (suffix === row.ext.toLowerCase() ||
          /^\.(pdf|hwp[x]?|docx?|xlsx?|pptx?|csv|txt|zip|exe|jpg|png)$/i.test(suffix)) &&
        !row.stem.endsWith(suffix)
      )
        return
      const reason = check(row.stem, value)
      results.set(id, { planned: !reason || reason === 'format' ? value : null, reason })
    })
  })
  for (const { id, to } of work.examples) {
    const result = results.get(id)
    if (result && result.reason !== 'restore' && (!work.instruction.trim() || !result.planned)) {
      const row = byId.get(id)
      if (row) {
        const tokens = (s: string) =>
          (maskStem(s, work.table).match(/<[^<>]+>/g) ?? []).sort().join('')
        if (tokens(row.stem) !== tokens(to)) {
          results.set(id, { planned: null, reason: 'restore' })
          continue
        }
      }
      results.set(id, { planned: to })
    }
  }
  return rows.map((row) => {
    const answer = results.get(row.id)
    const old = previous?.get(row.id)
    // Reserve the exact previous name, including any suffix, before allocating retry results.
    if (old && (!answer || (answer.reason && (!old.review || (!answer.planned && row.planned))))) {
      return { ...row, locked: { name: old.name, numbered: old.numbered } }
    }
    if (!answer)
      return work.retry
        ? row
        : { ...row, planned: null, reason: undefined, locked: undefined, position: undefined }
    return {
      ...row,
      planned: answer.planned,
      reason: answer.reason,
      position: work.positions.get(row.id),
      locked: undefined,
    }
  })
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
  const occupied = included.flatMap((row) => (row.locked ? [row.locked.name] : []))
  const { names, renamed } = resolveDuplicates(
    wanted.filter((_, i) => !included[i].locked),
    occupied,
  )
  let next = 0
  return new Map(
    included.map((row, i) => {
      const { name, numbered } = row.locked ?? { name: names[next], numbered: renamed[next] }
      if (!row.locked) next++
      const unsafe = !usable(stems[i]) || !safeName(name) || splitName(name).ext !== row.ext
      const issue = row.manual === null ? row.reason : undefined
      const reason =
        issue ??
        (unsafe ? (row.manual === null && !row.planned ? 'missing' : 'invalid') : undefined)
      const adjusted = stems[i] + row.ext !== wanted[i] || (!numbered && name !== wanted[i])
      return [row.id, { name, review: !!reason, reason, adjusted, numbered }]
    }),
  )
}
