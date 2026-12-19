import { BATCH, aiPayload, type AiExample } from './rename-ai'
import {
  applyOps,
  hasUnsafeNameChars,
  maskStem,
  newMaskTable,
  resolveDuplicates,
  safeName,
  sanitizeStem,
  splitName,
  unmaskStem,
  type AiPlan,
  type MaskTable,
} from './rename-core'
import {
  detectSchoolRule,
  exampleSchoolAliases,
  formatSchool,
  ordinary,
  sameSchoolBase,
  type SchoolRule,
} from './rename-privacy'

export type Reason =
  'restore' | 'missing' | 'failed' | 'interrupted' | 'school' | 'format' | 'unverified' | 'invalid'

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

const tokenLabel = (token: string) => /^<([가-힣]+)\d+>$/.exec(token)?.[1] ?? ''
const BARE_TOKEN = /(?:전화|주민|번호|이메일|이름|학번|학교|직접)\d+/g
const VARIABLE_VALUE = /^\d+(?:년|월|일|학년|반|번|기|차|호)?$/

function isSchoolExcludedByInstruction(instruction: string): boolean {
  return (
    /학교\s*(?:명|이름)?(?:은|는|을|를|도|만)?\s*(?:모두|다|전부|아예)?\s*(?:제외|삭제|빼|제거|없애|지우|지워|안\s*넣|넣지\s*말)/.test(
      instruction,
    ) || /(?:제외|삭제|빼|제거|없애)\s*(?:할|하는)?\s*학교/.test(instruction)
  )
}

function isAcronymOfSchool(stem: string, outputParts: readonly string[]): boolean {
  const srcSchools = schoolNames(stem)
  if (!srcSchools.length) return false
  for (const part of outputParts) {
    if (!/^[가-힣]{2,6}$/.test(part) || ordinary(part)) continue
    for (const full of srcSchools) {
      if (part[0] !== full[0] || part.length >= full.length) continue
      let pos = 0
      for (const ch of part) {
        pos = full.indexOf(ch, pos)
        if (pos < 0) break
        pos++
      }
      if (pos > 0) return true
    }
  }
  return false
}

function equivalentField(sourceVal: string, outputVal: string): boolean {
  if (sourceVal === outputVal) return true
  if (sameSchoolBase(sourceVal, outputVal)) return true
  if (/^\d+$/.test(sourceVal) && /^\d+$/.test(outputVal)) {
    if (Number(sourceVal) === Number(outputVal)) return true
    if (
      (sourceVal.length === 6 && outputVal.length === 8 && outputVal === '20' + sourceVal) ||
      (sourceVal.length === 8 && outputVal.length === 6 && sourceVal === '20' + outputVal)
    )
      return true
  }
  return false
}

function hasStrippedToken(plain: string, originalStem: string, table: MaskTable): boolean {
  const normPlain = plain.normalize('NFC')
  const matches = normPlain.match(BARE_TOKEN)
  if (!matches) return false
  const normOrig = originalStem.normalize('NFC')
  const plainCounts = new Map<string, number>()
  for (const token of matches) plainCounts.set(token, (plainCounts.get(token) ?? 0) + 1)
  for (const [token, count] of plainCounts) {
    const origCount = normOrig.split(token).length - 1
    if (count > origCount) return true
    if (origCount === 0 && table.byToken.has('<' + token + '>')) return true
  }
  return false
}

export function prepare(
  included: Row[],
  instruction: string,
  examples: Array<AiExample & { id: string }>,
  retry?: ReadonlySet<string>,
  privacy?: { selected: ReadonlyMap<string, string>; pending: number } | false,
) {
  const masking = privacy !== false
  const privacyState = privacy === false ? undefined : privacy
  const table = newMaskTable(privacyState?.selected)
  const schoolRule = masking ? detectSchoolRule(examples, privacyState?.selected) : null
  const payloads = []
  const targets = retry ? included.filter((r) => retry.has(r.id) && r.manual === null) : included
  const positions = new Map(included.map((r, i) => [r.id, retry ? (r.position ?? i) : i]))
  for (let i = 0; i < targets.length; i += BATCH) {
    payloads.push(
      aiPayload(instruction, targets.slice(i, i + BATCH), table, examples, '', schoolRule, masking),
    )
  }
  const omittedLabels = new Set<string>()
  let schoolMismatch = false
  let maskedMismatch = false
  const mismatchValues = new Set<string>()
  if (masking) {
    const maskedExamples =
      payloads[0]?.examples ??
      examples.slice(0, 5).map(({ from, to }) => ({
        from: maskStem(from, table),
        to: maskStem(to, table, exampleSchoolAliases(from, table.selected, schoolRule)),
      }))
    const fromLabels = new Set<string>()
    const keptLabels = new Set<string>()
    for (const ex of maskedExamples) {
      for (const t of ex.from.match(/<[^<>]+>/g) ?? []) fromLabels.add(tokenLabel(t))
      for (const t of ex.to.match(/<[^<>]+>/g) ?? []) keptLabels.add(tokenLabel(t))
    }
    for (const label of fromLabels) {
      if (label && !keptLabels.has(label)) omittedLabels.add(label)
    }
    const noteMismatch = (token: string) => {
      maskedMismatch = true
      if (tokenLabel(token) === '학교') schoolMismatch = true
      const original = table.byToken.get(token)
      if (original) mismatchValues.add(original)
    }
    if (omittedLabels.has('학교')) {
      const expectsSchool = /학교/.test(instruction) && !isSchoolExcludedByInstruction(instruction)
      const hasCustomSchoolRewrite =
        maskedExamples.length >= 2 &&
        maskedExamples.some((ex) => {
          const toParts = fields(ex.to)
          return toParts.some(
            (p, idx) =>
              idx % 2 === 0 &&
              p &&
              !/^<[^<>]+>$/.test(p) &&
              !ex.from.includes(p) &&
              !instruction.includes(p) &&
              !maskedExamples.every((other) => fields(other.to)[idx] === p),
          )
        })
      if (expectsSchool || hasCustomSchoolRewrite) {
        omittedLabels.delete('학교')
        schoolMismatch = true
        maskedMismatch = true
        for (const ex of maskedExamples) {
          for (const token of ex.from.match(/<학교\d+>/g) ?? []) noteMismatch(token)
        }
      }
    }
    for (const ex of maskedExamples) {
      const fromTokens = ex.from.match(/<[^<>]+>/g) ?? []
      const toTokens = ex.to.match(/<[^<>]+>/g) ?? []
      const remaining = [...fromTokens]
      for (const token of toTokens) {
        const pos = remaining.indexOf(token)
        if (pos < 0) {
          noteMismatch(token)
        } else {
          remaining.splice(pos, 1)
        }
      }
      for (const token of remaining) {
        if (!omittedLabels.has(tokenLabel(token))) {
          noteMismatch(token)
        }
      }
    }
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
  const invalid = (masking && !!table.invalid) || !!oversized
  const longName = oversized?.names.find((n) => n.stem.length > 200)
  const longExample =
    oversized?.examples?.findIndex((e) => e.from.length > 200 || e.to.length > 200) ?? -1
  const problem =
    (masking ? table.invalidSource : undefined) ??
    (longName
      ? targets.find((r) => r.id === longName.id)?.stem
      : longExample >= 0
        ? examples[longExample].from
        : oversized
          ? instruction
          : undefined)
  const blocked = invalid || (masking && (!!privacyState?.pending || maskedMismatch))
  return {
    masking,
    table,
    schoolRule,
    omittedLabels,
    maskedMismatch,
    schoolMismatch,
    mismatchValues,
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
  ).filter((name) => !ordinary(name))
}
function inferRules(
  examples: AiExample[],
  instruction: string,
  omittedLabels: ReadonlySet<string> = new Set(),
  allStems: readonly string[] = [],
) {
  const samples = examples.map((e) => ({ source: fields(e.from), target: fields(e.to) }))
  const allFields = allStems.map(fields)
  const first = samples[0]?.target ?? []
  const consistent = samples.length >= 2 && samples.every((s) => s.target.length === first.length)
  const requiresSchool =
    !omittedLabels.has('학교') &&
    ((/학교\s*(명|이름)/.test(instruction) && !isSchoolExcludedByInstruction(instruction)) ||
      (samples.length >= 2 &&
        examples.every((e) => schoolNames(e.to).some((name) => sameSchoolBase(e.from, name)))))
  const borrowed = new Set(
    samples.flatMap((s) =>
      s.target.filter(
        (part, i) =>
          /^[가-힣]{2,4}$/.test(part) &&
          !(samples.length >= 2 && samples.every((other) => other.target[i] === part)) &&
          (s.source.includes(part) || samples.some((other) => other.target[i] !== part)) &&
          !instruction.includes(part),
      ),
    ),
  )
  const isFixedSlot = (i: number, part: string): boolean => {
    if (i % 2 === 1) return true
    if (instruction.includes(part)) return true
    if (!samples.every((s) => s.source.includes(part))) return true
    if (schoolNames(part).length > 0 || VARIABLE_VALUE.test(part)) return false
    const srcPos = samples[0].source.indexOf(part)
    if (
      srcPos >= 0 &&
      samples.every((s) => s.source[srcPos] === part) &&
      allFields.some((f) => f[srcPos] && f[srcPos] !== part)
    )
      return false
    return true
  }
  return (stem: string, value: string): { reason: Reason; keepPlanned?: boolean } | undefined => {
    const source = fields(stem)
    const output = fields(value)
    // Short endings are ambiguous in ordinary words unless a school field is requested.
    const schools = schoolNames(value).filter((name) => requiresSchool || /학교$|교$/.test(name))
    const commonSchool = schools.length > 0 && schools.every((name) => instruction.includes(name))
    if (requiresSchool && !schoolNames(stem).length && !commonSchool)
      return { reason: 'school', keepPlanned: schools.length === 0 }
    if (
      schools.some((name) => !sameSchoolBase(stem, name) && !instruction.includes(name)) ||
      output.some((part) => borrowed.has(part) && !stem.normalize('NFC').includes(part))
    )
      return { reason: 'unverified' }
    if (requiresSchool && !schools.length && !isAcronymOfSchool(stem, output))
      return { reason: 'unverified' }
    if (!consistent || first.length < 3) return
    if (output.length !== first.length) return { reason: 'format', keepPlanned: true }
    for (const [i, part] of first.entries()) {
      if (samples.every((s) => s.target[i] === part)) {
        if (isFixedSlot(i, part) && output[i] !== part)
          return { reason: 'format', keepPlanned: true }
      } else if (i % 2 === 0) {
        const pos = samples[0].source.indexOf(part)
        if (
          pos >= 0 &&
          samples.every((s) => s.source[pos] === s.target[i]) &&
          source[pos] !== undefined &&
          !equivalentField(source[pos], output[i])
        )
          return { reason: 'format', keepPlanned: true }
      }
    }
  }
}

function usable(text: string) {
  return /[^.\s]/.test(text) && !/[\ud800-\udfff]/u.test(text)
}

function evaluateBatches(
  rows: Row[],
  work: ReturnType<typeof prepare>,
  batches: Array<{ batch: number; answer: AiPlan | null; fallbackReason?: Reason }>,
) {
  const results = new Map<string, { planned: string | null; reason?: Reason }>()
  const validation = newMaskTable(work.table.selected)
  const check = inferRules(
    work.examples,
    work.instruction,
    work.omittedLabels,
    rows.filter((r) => !r.excluded).map((r) => r.stem),
  )
  const restore = (raw: string, schoolRule?: SchoolRule | null) =>
    unmaskStem(raw, work.table, (token, original) =>
      schoolRule && token.startsWith('<학교') ? formatSchool(original, schoolRule) : original,
    )
  const byId = new Map(rows.map((r) => [r.id, r]))
  for (const { batch, answer, fallbackReason = 'missing' } of batches) {
    const payload = work.payloads[batch]
    if (!payload) continue
    const { names } = payload
    for (const { id } of names)
      results.set(id, { planned: null, reason: answer ? 'unverified' : fallbackReason })
    if (!answer) continue
    const mapped = new Map<string, string | null>()
    if (answer.mode === 'mapping') {
      let invalidBatch = false
      for (const { id, stem } of answer.items) {
        if (!names.some((row) => row.id === id)) {
          invalidBatch = true
          break
        }
        mapped.set(id, mapped.has(id) ? null : stem)
      }
      if (invalidBatch) continue
    }
    names.forEach(({ id, stem }) => {
      const row = byId.get(id)
      if (!row) return
      if (work.masking) {
        if (/<(전화|주민|번호|이메일)/.test(row.stem) || maskStem(row.stem, work.table) !== stem)
          return
      } else if (row.stem.normalize('NFC') !== stem) {
        return
      }
      const raw =
        answer.mode === 'mapping'
          ? mapped.get(id)
          : applyOps(stem, answer.operations, work.positions.get(id)!)
      if (raw === null) return
      if (!raw || !usable(raw)) {
        results.set(id, { planned: null, reason: 'missing' })
        return
      }
      let value = raw
      if (work.masking) {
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
          owned.some((token) => !work.omittedLabels.has(tokenLabel(token))) ||
          /[<>@]/.test(plain) ||
          hasStrippedToken(plain, row.stem, work.table) ||
          maskStem(plain, validation) !== plain.normalize('NFC')
        )
          return
        value = restore(raw, work.schoolRule)
        const normalized = value.normalize('NFC').replace(/\s+/g, ' ').trim()
        if (raw.includes('<') && hasUnsafeNameChars(normalized)) return
      }
      const suffix = splitName(value.trim()).ext.toLowerCase()
      if (
        suffix &&
        (suffix === row.ext.toLowerCase() ||
          /^\.(pdf|hwp[x]?|docx?|xlsx?|pptx?|csv|txt|zip|exe|jpg|png)$/i.test(suffix)) &&
        !row.stem.endsWith(suffix)
      )
        return
      const issue = check(row.stem, value)
      results.set(id, {
        planned: !issue || issue.keepPlanned ? value : null,
        reason: issue?.reason,
      })
    })
  }
  for (const { id, to } of work.examples) {
    const result = results.get(id)
    if (result && result.reason !== 'restore' && (!work.instruction.trim() || !result.planned)) {
      const row = byId.get(id)
      if (row && work.masking) {
        const fromTokens = maskStem(row.stem, work.table).match(/<[^<>]+>/g) ?? []
        const aliases = exampleSchoolAliases(row.stem, work.table.selected, work.schoolRule)
        const toTokens = maskStem(to, work.table, aliases).match(/<[^<>]+>/g) ?? []
        const remaining = [...fromTokens]
        let valid = true
        for (const token of toTokens) {
          const pos = remaining.indexOf(token)
          if (pos < 0) {
            valid = false
            break
          }
          remaining.splice(pos, 1)
        }
        if (!valid || remaining.some((token) => !work.omittedLabels.has(tokenLabel(token)))) {
          results.set(id, { planned: null, reason: 'restore' })
          continue
        }
      }
      results.set(id, { planned: to })
    }
  }
  return results
}

/** Apply a single completed batch immediately so partial progress survives stop or failures. */
export function applyBatchAnswer(
  rows: Row[],
  work: ReturnType<typeof prepare>,
  batchIndex: number,
  answer: AiPlan | null,
  fallbackReason: Reason = 'failed',
  resetPending = false,
): Row[] {
  const results = evaluateBatches(rows, work, [{ batch: batchIndex, answer, fallbackReason }])
  const previous = work.retry ? finalNames(rows.filter((r) => !r.excluded)) : undefined
  return rows.map((row) => {
    const answerResult = results.get(row.id)
    const old = previous?.get(row.id)
    if (
      old &&
      (!answerResult ||
        (answerResult.reason && (!old.review || (!answerResult.planned && row.planned))))
    ) {
      return { ...row, locked: { name: old.name, numbered: old.numbered } }
    }
    if (!answerResult) {
      if (!work.retry && resetPending) {
        if (work.positions.has(row.id)) {
          return {
            ...row,
            planned: null,
            reason: 'interrupted',
            locked: undefined,
            position: work.positions.get(row.id),
          }
        }
        return { ...row, planned: null, reason: undefined, locked: undefined, position: undefined }
      }
      return row
    }
    return {
      ...row,
      planned: answerResult.planned,
      reason: answerResult.reason,
      position: work.positions.get(row.id),
      locked: undefined,
    }
  })
}

/** Mark unfinished batches as interrupted without touching completed or locked rows. */
export function markInterruptedBatches(
  rows: Row[],
  work: ReturnType<typeof prepare>,
  unfinishedBatches: readonly number[],
): Row[] {
  const ids = new Set<string>()
  for (const batch of unfinishedBatches) {
    for (const item of work.payloads[batch]?.names ?? []) ids.add(item.id)
  }
  if (!ids.size) return rows
  return rows.map((row) => {
    if (!ids.has(row.id) || row.manual !== null) return row
    if (work.retry && row.planned && !row.reason) return row
    return {
      ...row,
      planned: null,
      reason: 'interrupted',
      position: work.positions.get(row.id),
      locked: undefined,
    }
  })
}

/** Use only this row's masked input when applying a plan or restoring tokens. */
export function applyAnswers(
  rows: Row[],
  work: ReturnType<typeof prepare>,
  answers: (AiPlan | null)[],
): Row[] {
  const results = evaluateBatches(
    rows,
    work,
    work.payloads.map((_, batch) => ({ batch, answer: answers[batch], fallbackReason: 'missing' })),
  )
  const previous = work.retry ? finalNames(rows.filter((r) => !r.excluded)) : undefined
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
  const resolve = (wanted: string[]) => {
    const occupied = included.flatMap((row) => (row.locked ? [row.locked.name] : []))
    const { names, renamed } = resolveDuplicates(
      wanted.filter((_, i) => !included[i].locked),
      occupied,
    )
    let next = 0
    return included.map((row) => {
      const out = row.locked ?? { name: names[next], numbered: renamed[next] }
      if (!row.locked) next++
      return out
    })
  }
  const wanted = stems.map((stem, i) => sanitizeStem(stem) + included[i].ext)
  const first = resolve(wanted)
  const reasons = included.map((row, i): Reason | undefined => {
    const { name } = first[i]
    const unsafe = !usable(stems[i]) || !safeName(name) || splitName(name).ext !== row.ext
    const issue = row.manual === null ? row.reason : undefined
    return (
      issue ?? (unsafe ? (row.manual === null && !row.planned ? 'missing' : 'invalid') : undefined)
    )
  })
  // A name still waiting for review is saved under its original name, so the download never
  // waits on review and never carries a name nobody accepted. Edits replace it as usual.
  const saved = reasons.some(Boolean)
    ? wanted.map((name, i) =>
        reasons[i] ? sanitizeStem(included[i].stem) + included[i].ext : name,
      )
    : wanted
  const resolved = saved === wanted ? first : resolve(saved)
  return new Map(
    included.map((row, i) => {
      const { name, numbered } = resolved[i]
      const reason = reasons[i]
      const adjusted = reason
        ? !numbered && name !== row.file.name
        : stems[i] + row.ext !== wanted[i] || (!numbered && name !== wanted[i])
      return [row.id, { name, review: !!reason, reason, adjusted, numbered }]
    }),
  )
}
