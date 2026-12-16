import { memo, useState } from 'react'
import { useI18n } from '../locale'
import { privacyMessages } from './privacy-messages'
import {
  samePosition,
  type PrivacyOptions,
  type SchoolRule,
  type inspectPrivacy,
} from './rename-privacy'
import type { Row, prepare } from './rename-review'
import type { AiExample } from './rename-ai'

const count = (text: string, n: number) => text.replace('{n}', String(n))
type Work = ReturnType<typeof prepare>
export const RenamePrivacy = memo(function RenamePrivacy({
  enabled,
  onToggle,
  instruction,
  report,
  options,
  change,
  rows,
  examples,
  busy,
  invalid,
  problem,
  schoolRule,
  maskedMismatch,
  schoolMismatch,
  mismatchValues,
  draft,
  setDraft,
}: {
  enabled: boolean
  onToggle: (next: boolean) => void
  instruction: string
  report: ReturnType<typeof inspectPrivacy>
  options: PrivacyOptions
  change: (next: PrivacyOptions) => void
  rows: Row[]
  examples: AiExample[]
  busy: boolean
  invalid: boolean
  problem?: string
  schoolRule?: SchoolRule | null
  maskedMismatch?: boolean
  schoolMismatch?: boolean
  mismatchValues?: ReadonlySet<string>
  draft: string
  setDraft: (value: string) => void
}) {
  const m = privacyMessages(useI18n().lang)
  const value = draft.trim().normalize('NFC')
  const [expand, setExpand] = useState(false)
  const related = samePosition(value, examples, rows)
  const add = expand && related.length > 1 ? related : [value]
  const inputs = [
    instruction,
    ...rows.map((r) => r.stem),
    ...examples.flatMap((e) => [e.from, e.to]),
  ]
  const locations = value
    ? inputs
        .map((text) => text.normalize('NFC'))
        .filter((text) => add.some((v) => text.includes(v)))
    : []
  const partial = locations.some((text) =>
    add.some((v) => {
      const chunks = text.split(v)
      return chunks
        .slice(1)
        .some((after, i) => /[\p{L}\p{N}]$/u.test(chunks[i]) || /^[\p{L}\p{N}]/u.test(after))
    }),
  )
  const fields = [
    ...new Set(examples.flatMap((e) => e.from.normalize('NFC').match(/[가-힣A-Za-z0-9]+/g) ?? [])),
  ]
  const keepHide = () => new Map([...options.decisions].filter(([, v]) => v === 'hide'))
  const decide = (key: string, action: 'hide' | 'allow') => {
    if (action === 'allow' && !window.confirm(m.confirmAllow)) return
    change({ ...options, decisions: new Map(options.decisions).set(key, action) })
  }
  const mismatchGroups = report.groups.filter(
    (g) =>
      g.decision !== 'allow' &&
      ((schoolMismatch && g.kind === 'school') ||
        (!!mismatchValues?.size && g.values.some((v) => mismatchValues.has(v)))),
  )
  const allowMismatched = () => {
    if (!mismatchGroups.length || !window.confirm(m.confirmAllow)) return
    const decisions = new Map(options.decisions)
    for (const g of mismatchGroups) decisions.set(g.key, 'allow')
    change({ ...options, decisions })
  }
  return (
    <section className={'tr-protect' + (enabled ? ' is-on' : ' is-off')} aria-label={m.title}>
      <div className="tr-protect-head">
        <div className="tr-protect-title">
          <strong>{m.title}</strong>
          <span className={'tr-mode-pill' + (enabled ? ' is-on' : '')}>
            {enabled ? m.modeOn : m.modeOff}
          </span>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={enabled}
          aria-label={m.title}
          className={'tr-switch' + (enabled ? ' is-on' : '')}
          disabled={busy}
          onClick={() => onToggle(!enabled)}
        >
          <span className="tr-switch-knob" />
        </button>
      </div>
      <p>{enabled ? m.onDesc : m.offDesc}</p>
      {enabled && (
        <>
          <p>{m.notice}</p>
          {report.pending > 0 && <strong role="status">{count(m.pending, report.pending)}</strong>}
          {report.groups.length > 0 && (
            <div className="tr-groups">
              {report.groups.map((group) => (
                <div key={group.key} className="tr-group">
                  <details>
                    <summary>
                      {m[group.kind]} · {count(m.occurrences, group.count)} · {group.values[0]}
                      {group.values.length > 1 ? ' …' : ''}
                    </summary>
                    <p>{group.values.join(' · ')}</p>
                  </details>
                  {(['hide', 'allow'] as const).map((action) => (
                    <button
                      type="button"
                      key={action}
                      aria-pressed={group.decision === action}
                      disabled={busy}
                      className={'tr-choice tr-choice-' + action}
                      onClick={() => decide(group.key, action)}
                    >
                      {m[action]}
                    </button>
                  ))}
                </div>
              ))}
            </div>
          )}
          {report.pending > 0 && (
            <button
              className="tr-choice tr-protect-all"
              type="button"
              disabled={busy}
              onClick={() => {
                const decisions = new Map(options.decisions)
                for (const g of report.groups) if (!g.decision) decisions.set(g.key, 'hide')
                change({ ...options, decisions })
              }}
            >
              {m.confirm}
            </button>
          )}
          <details className="tr-extra">
            <summary>
              {m.custom}
              {report.direct.length ? ` (${report.direct.length})` : ''}
            </summary>
            {!!fields.length && (
              <div className="tr-pick">
                <strong>{m.local}</strong>
                <br />
                {fields.map((field) => (
                  <button
                    type="button"
                    key={field}
                    className="tr-choice"
                    aria-pressed={field === value}
                    disabled={busy}
                    onClick={() => {
                      setDraft(field)
                      setExpand(false)
                    }}
                  >
                    {field}
                  </button>
                ))}
              </div>
            )}
            <div className="tr-custom">
              <input
                className="tr-field"
                aria-label={m.custom}
                placeholder={m.custom}
                autoComplete="off"
                spellCheck={false}
                disabled={busy}
                value={draft}
                onChange={(e) => {
                  setDraft(e.target.value)
                  setExpand(false)
                }}
              />
              <button
                className="tr-choice"
                type="button"
                disabled={busy || !locations.length}
                onClick={() => {
                  if (partial && !window.confirm(m.partial)) return
                  change({
                    custom: [...new Set([...options.custom, ...add])],
                    decisions: keepHide(),
                  })
                  setDraft('')
                  setExpand(false)
                }}
              >
                {m.add}
              </button>
              {value && (
                <button
                  className="tr-choice tr-clear-draft"
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setDraft('')
                    setExpand(false)
                  }}
                >
                  {m.clearDraft}
                </button>
              )}
            </div>
            {value && (
              <div>
                <p className="tr-draft-note" role="status">
                  {locations.length ? m.draftPending : m.draftNotFound}
                </p>
                {related.length > 1 && (
                  <label>
                    <input
                      type="checkbox"
                      checked={expand}
                      onChange={(e) => setExpand(e.target.checked)}
                      disabled={busy}
                    />
                    {m.position} ({related.length})
                  </label>
                )}
                <details>
                  <summary>
                    {count(
                      m.occurrences,
                      locations.reduce(
                        (n, text) => n + add.reduce((c, v) => c + text.split(v).length - 1, 0),
                        0,
                      ),
                    )}
                  </summary>
                  <p>{locations.join(' · ')}</p>
                </details>
              </div>
            )}
            {report.direct.map((item) => (
              <div key={item.value}>
                {item.value} · {count(m.occurrences, item.count)}{' '}
                <button
                  type="button"
                  disabled={busy}
                  className="tr-choice"
                  onClick={() =>
                    change({
                      custom: options.custom.filter((v) => v !== item.value),
                      decisions: keepHide(),
                    })
                  }
                >
                  {m.remove}
                </button>
              </div>
            ))}
          </details>
          {schoolRule && !maskedMismatch && (
            <p className="tr-local-note" role="status">
              {m.schoolLocal}
            </p>
          )}
          {maskedMismatch && (
            <div className="tr-blocked" role="alert">
              <p>{m.maskedMismatch}</p>
              {mismatchGroups.length > 0 && (
                <button
                  type="button"
                  className="tr-choice tr-allow-school"
                  disabled={busy}
                  onClick={allowMismatched}
                >
                  {schoolMismatch && mismatchGroups.every((g) => g.kind === 'school')
                    ? m.allowSchool
                    : m.allow}
                </button>
              )}
            </div>
          )}
        </>
      )}
      {invalid && (
        <p className="tr-blocked" role="alert">
          {m.blocked}
          {problem && (
            <>
              {' '}
              <span>
                {m.local}: {problem}
              </span>
            </>
          )}
        </p>
      )}
    </section>
  )
})

export const PayloadPreview = memo(function PayloadPreview({
  work,
  rows,
}: {
  work: Work
  rows: Row[]
}) {
  const m = privacyMessages(useI18n().lang)
  const [page, setPage] = useState(0)
  const batches = work.payloads
  const index = Math.min(page, batches.length - 1)
  const payload = batches[index]
  if (!payload) return null
  const names = new Map(rows.map((r) => [r.id, r.stem]))
  const summary = [
    count(
      m.files,
      batches.reduce((n, b) => n + b.names.length, 0),
    ),
    count(m.batches, batches.length),
    count(m.examples, work.examples.length),
  ].join(' · ')
  function pair(source: string, masked: string, key: string) {
    return (
      <div key={JSON.stringify([index, key, source, masked])} className="tr-pair">
        <span>{masked}</span>
        {source !== masked && (
          <details>
            <summary>{m.local}</summary>
            {source}
          </details>
        )}
      </div>
    )
  }
  return (
    <div className="tr-preview">
      <strong>{summary}</strong>
      {batches.length > 1 && (
        <select
          aria-label={count(m.batches, batches.length)}
          value={index}
          onChange={(e) => setPage(Number(e.target.value))}
        >
          {batches.map((b, i) => (
            <option key={i} value={i}>
              {i + 1} / {batches.length} · {count(m.files, b.names.length)}
            </option>
          ))}
        </select>
      )}
      <div key={index} className="tr-preview-body">
        {payload.instruction && (
          <>
            <strong>{m.instruction}</strong>
            {pair(work.instruction, payload.instruction, 'instruction')}
          </>
        )}
        <strong>{count(m.examples, work.examples.length)}</strong>
        {payload.examples?.map((ex, i) =>
          pair(
            work.examples[i].from + ' → ' + work.examples[i].to,
            ex.from + ' → ' + ex.to,
            'example' + i,
          ),
        )}
        <strong>
          {m.sent} · {count(m.files, payload.names.length)}
        </strong>
        {payload.names.map((n) => pair(names.get(n.id) ?? '', n.stem, n.id))}
      </div>
      <details>
        <summary>{m.details}</summary>
        <pre>{JSON.stringify(batches, null, 2)}</pre>
      </details>
    </div>
  )
})
