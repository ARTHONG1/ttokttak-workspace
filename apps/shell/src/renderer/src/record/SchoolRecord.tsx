import { DirectTransferControls, useDirectTransferProgress } from '../direct-transfer-controls'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { ReactElement } from 'react'
import { isWebEdition } from '../edition'
import { behaviorText } from '../i18n/strings-record-behavior'
import { useI18n } from '../locale'
import type { WebRecordDraft } from '../web-work-ai'
import {
  cleanDraft,
  fits,
  neisBytes as draftBytes,
  target,
  type DraftKey,
} from '../../../../../../web/runtime/record-policy.mjs'
import { ExtensionSendGuide } from '../extension-send-guide'
import { FeatureVideoButton, RECORD_VIDEO } from '../sign/sign-video'
import {
  Back,
  Modal,
  SpecialAiPicker,
  ToastView,
  copyText,
  downloadBlob,
  useToast,
} from '../special-common'
import {
  ACTIVITY_SYSTEM,
  BEHAVIOR_SYSTEM,
  COMPACT_SYSTEM,
  CUSTOM_SUBJECT,
  LENGTHS,
  LEVELS,
  MAX_SESSIONS,
  MAX_STUDENTS,
  MODES,
  SCHOOL_LEVELS,
  SESSIONS_KEY,
  SETTINGS_KEY,
  SUBJECTS,
  SUBJECT_SYSTEM,
  activityAreas,
  activityProblem,
  activityRequest,
  areaLabel,
  behaviorRequest,
  byteLimit,
  cleanReply,
  compactExamples,
  compactRequest,
  commonProblem,
  decodeCsvBytes,
  emptyInfo,
  hasContent,
  neisBytes,
  resizeStudents,
  rosterNames,
  runPool,
  sessionTitle,
  sessionsFrom,
  studentsFromCsv,
  studentsToCsv,
  subjectOf,
  subjectRequest,
  templateCsv,
  workFrom,
  type ActivityArea,
  type CommonInfo,
  type Level,
  type RecordMode,
  type SavedSession,
  type SchoolLevel,
  type Student,
  type StudentFields,
  type Work,
} from './record-core'
import { NEIS_RECORD, recordPackageFromWork, recordSendProblem, sendRecord } from './record-send'
import { offerWork, type OfferedWork } from '../work-pull'
import { askRecordAi, cancelRecordAi, rewordWithAi, studentsAtOnce } from './record-ai'
import {
  NOT_REWORDED,
  WARN_FLOOR,
  rewordTargets,
  sharedPhrases,
  similarPairs,
  similarity,
  warnings,
  warningsOf,
  type Entry,
  type Warning,
} from './record-similarity'
import './school-record.css'

/**
 * 똑딱업무 > 생기부: 교과 세특 and 행발 drafts for NEIS, after the author's ACE 세특&행발.
 * The teacher sets the length and any instruction, fills in the students (by hand, from
 * a class list or from a CSV), and the connected AI writes one student at a time. The
 * result stays editable, with NEIS's byte count beside it, and leaves as a copy, a CSV, or
 * straight into NEIS: [나이스로 보내기] hands the class to the 똑딱작업실 extension, which
 * types it into the NEIS grid.
 */

const newId = (): string => crypto.randomUUID()

const newStudent = (fields: Partial<StudentFields> = {}): Student => ({
  id: newId(),
  name: '',
  level: '상',
  notes: '',
  result: '',
  ...fields,
})

const emptyWork = (): Work => ({
  length: 'medium',
  instructions: '',
  info: emptyInfo(),
  students: [newStudent()],
})

type Works = Record<RecordMode, Work>

const elementaryGrades = [1, 2, 3, 4, 5, 6]

function draftKey(mode: RecordMode, work: Work): DraftKey {
  const kind = mode === 'subject' && work.info.schoolLevel === 'elementary' ? 'elementary' : mode
  return mode === 'activity'
    ? { kind, length: work.length, area: areaLabel(work.info) }
    : { kind, length: work.length }
}

function webDraft(mode: RecordMode, work: Work, student: Student): WebRecordDraft {
  const { info } = work
  const common = {
    ...draftKey(mode, work),
    notes: student.notes.trim(),
    custom: Boolean(work.instructions.trim()),
  }
  if (mode === 'behavior') {
    const grade = elementaryGrades.find((n) => String(n) === info.grade) ?? null
    return { ...common, grade, school: grade ? 'elementary' : '' }
  }
  const school = info.schoolLevel
  const gradeNumber = Number(/^([1-6])(?:\s*학년)?$/u.exec(info.grade.trim())?.[1])
  const grade = gradeNumber <= (school === 'elementary' ? 6 : 3) ? gradeNumber : null
  if (mode === 'activity') {
    return {
      ...common,
      school,
      grade,
      area: areaLabel(info),
      activity: info.activityName.trim(),
      content: info.activityContent.trim(),
    }
  }
  return {
    ...common,
    school,
    grade,
    subject: subjectOf(info),
    unit: info.unitName.trim(),
    task: info.assignmentDesc.trim(),
    standard: info.achievementStandard.trim(),
    level: student.level,
  }
}

/** the settings of the last visit; the students start empty */
function initialWorks(): Works {
  const works: Works = { subject: emptyWork(), behavior: emptyWork(), activity: emptyWork() }
  try {
    const saved = JSON.parse(localStorage.getItem(SETTINGS_KEY) || 'null') as Record<
      string,
      unknown
    > | null
    if (saved) {
      for (const mode of ['subject', 'behavior', 'activity'] as const) {
        const kept = workFrom(saved[mode], newId)
        works[mode] = { ...kept, students: [newStudent()] }
      }
    }
  } catch {
    // nothing remembered: start empty
  }
  return works
}

const RESULT_NAME: Record<RecordMode, string> = {
  subject: '세특',
  behavior: '행발',
  activity: '특기사항',
}
const NOTES_LABEL: Record<RecordMode, string> = {
  subject: '개별 관찰 및 특성 기록 (선택)',
  behavior: '학생 관찰 및 특성 기록',
  activity: '학생 역할 및 관찰 기록 (선택)',
}
const NOTES_HINT: Record<RecordMode, string> = {
  subject: '예: 평소 질문이 많고 호기심이 강함. 실험 과정에서 변인 통제 능력이 탁월함.',
  behavior:
    '예: 수업 시간에 적극적으로 질문하고 친구들에게 친절하게 설명해 줌. 맡은 일을 끝까지 해냄.',
  activity: '예: 모둠장으로 실험 순서를 정하고 측정 결과를 표로 정리해 발표함.',
}
const CSV_NAME: Record<RecordMode, string> = {
  subject: '학생_세특.csv',
  behavior: '학생_행동특성_및_종합의견.csv',
  activity: '학생_창체_특기사항.csv',
}

const savedAtText = (iso: string): string => {
  const time = new Date(iso)
  return Number.isNaN(time.getTime())
    ? ''
    : time.toLocaleString('ko-KR', { dateStyle: 'medium', timeStyle: 'short' })
}

export function RecordIcon(): ReactElement {
  return (
    <svg width="26" height="26" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <rect x="4" y="3.5" width="16" height="17" rx="2.4" stroke="currentColor" strokeWidth="1.7" />
      <circle cx="9.3" cy="9.2" r="1.9" stroke="currentColor" strokeWidth="1.5" />
      <path
        d="M6.6 14.4c.5-1.4 1.5-2.1 2.7-2.1s2.2.7 2.7 2.1M14.2 8.2h3.2M14.2 11.3h3.2M6.8 17.3h10.6"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
    </svg>
  )
}

function Segs<T extends string>({
  label,
  options,
  value,
  onPick,
  small = false,
  testId,
}: {
  label: string
  options: readonly { id: T; label: string }[]
  value: T
  onPick: (id: T) => void
  small?: boolean
  testId?: string
}): ReactElement {
  return (
    <div className={'sr-segs' + (small ? ' is-small' : '')} role="group" aria-label={label}>
      {options.map((o) => (
        <button
          key={o.id}
          type="button"
          className={'sr-seg' + (o.id === value ? ' is-on' : '')}
          aria-pressed={o.id === value}
          data-testid={testId ? testId + '-' + o.id : undefined}
          onClick={() => onPick(o.id)}
        >
          {o.label}
        </button>
      ))}
    </div>
  )
}

const LEVEL_OPTIONS = LEVELS.map((level) => ({ id: level, label: level }))

/** what a rewording compares against: from this much on another text counts as alike */
const REWORD_FLOOR = 30

/** after the teacher stops typing in a text, this long until it is compared again */
const SIMILARITY_SETTLE_MS = 1000

/**
 * The web edition's AI buttons wait after a press, so repeated presses on the free web AI are
 * kept off its bill: a whole-class button (전체 생성, 겹치는 글 한꺼번에 바꾸기) this long, a
 * student's own button (생성, 다시 생성, 표현 바꾸기) this long for that student and button
 * only. The server holds its own limit per work space (web/runtime/vertex-auth.cjs).
 */
const CLASS_AI_WAIT_MS = 30_000
const STUDENT_AI_WAIT_MS = 15_000

/** the students' texts, as the similarity counting reads them */
const textsOf = (work: Work): (Entry & { id: string })[] =>
  work.students.map((s, i) => ({
    id: s.id,
    name: s.name.trim() || i + 1 + '번',
    text: s.result.trim(),
  }))

/** The inputs that determine a student's answer, including their hand-edited result. */
const generationInputs = (work: Work, student: Student): string =>
  JSON.stringify([work.length, work.instructions, work.info, student])

/** a request [멈추기] called off: not a failure, and its answer (if any) is dropped */
class Stopped extends Error {
  constructor() {
    super('멈췄어요.')
  }
}

export function SchoolRecord({
  onBack,
  backLabel = '똑딱업무',
  showAiPicker = true,
  studentsAtOnceOverride,
}: {
  onBack: () => void
  /** the light 생기부 page (/saenggibu) goes back to the whole app instead */
  backLabel?: string
  /** the light 생기부 page asks the server's model, so it shows no AI picker */
  showAiPicker?: boolean
  /** students a whole-class run writes at once, in place of the chosen AI's (studentsAtOnce) */
  studentsAtOnceOverride?: number
}): ReactElement {
  const { lang } = useI18n()
  const [mode, setMode] = useState<RecordMode>('subject')
  const [works, setWorks] = useState<Works>(initialWorks)
  const worksRef = useRef(works)
  worksRef.current = works
  /** the students being written, and whether a whole-class run is going */
  const [busy, setBusy] = useState<Record<RecordMode, string[]>>({
    subject: [],
    behavior: [],
    activity: [],
  })
  const [running, setRunning] = useState<Record<RecordMode, boolean>>({
    subject: false,
    behavior: false,
    activity: false,
  })
  const stop = useRef<Record<RecordMode, boolean>>({
    subject: false,
    behavior: false,
    activity: false,
  })
  /** the AI requests each tab has running: [멈추기] calls them off instead of waiting for them */
  const inflight = useRef<Record<RecordMode, Set<string>>>({
    subject: new Set(),
    behavior: new Set(),
    activity: new Set(),
  })
  /** [다시 생성]s per student (mode:id): 똑딱AI's short format asks each for the next variant */
  const calledOff = useRef(new Set<string>())
  /** A replaced roster/session must never accept replies from the previous work. */
  const revision = useRef<Record<RecordMode, number>>({ subject: 0, behavior: 0, activity: 0 })
  const pending = useRef<Record<RecordMode, Set<string>>>({
    subject: new Set(),
    behavior: new Set(),
    activity: new Set(),
  })
  const wholePending = useRef<Record<RecordMode, boolean>>({
    subject: false,
    behavior: false,
    activity: false,
  })
  const rosterPending = useRef(false)
  const importRevision = useRef(0)
  const sendingPending = useRef(false)
  const workRevision = useRef<Record<RecordMode, number>>({
    subject: 0,
    behavior: 0,
    activity: 0,
  })
  const [sessions, setSessions] = useState<SavedSession[]>(() => {
    try {
      return sessionsFrom(localStorage.getItem(SESSIONS_KEY), newId)
    } catch {
      return []
    }
  })
  const [listOpen, setListOpen] = useState(false)
  const [loadOpen, setLoadOpen] = useState(false)
  const [clearOpen, setClearOpen] = useState(false)
  const [readingRoster, setReadingRoster] = useState(false)
  const [showProblem, setShowProblem] = useState(false)
  const [countText, setCountText] = useState<string | null>(null)
  const csvRef = useRef<HTMLInputElement>(null)
  const [toast, say] = useToast()
  /** web: until when each AI button waits after its last press, by button (and student) */
  const aiWaitUntil = useRef(new Map<string, number>())
  /** the time the shown waits are counted from, moved on while any wait runs */
  const [aiClock, setAiClock] = useState(() => Date.now())
  const aiWaiting = [...aiWaitUntil.current.values()].some((until) => until > aiClock)
  useEffect(() => {
    if (!aiWaiting) return
    const timer = setInterval(() => setAiClock(Date.now()), 250)
    return () => clearInterval(timer)
  }, [aiWaiting])
  /** the seconds a button still waits (0: it may be pressed) */
  const aiWaitLeft = (button: string): number =>
    Math.max(0, Math.ceil(((aiWaitUntil.current.get(button) ?? 0) - aiClock) / 1000))
  /** an AI press: on the web it starts that button's wait, or is refused while one runs */
  const takeAiTurn = (button: string, waitMs: number): boolean => {
    if (!isWebEdition()) return true
    const now = Date.now()
    const until = aiWaitUntil.current.get(button) ?? 0
    if (now < until) {
      say(Math.ceil((until - now) / 1000) + '초 뒤에 다시 할 수 있어요.', true)
      return false
    }
    aiWaitUntil.current.set(button, now + waitMs)
    setAiClock(now)
    return true
  }
  /** a wait shown after a button's label */
  const waitText = (button: string): string => {
    const left = aiWaitLeft(button)
    return left > 0 ? ' · ' + left + '초' : ''
  }
  /** the student whose shared wording is shown, as mode + ':' + id */
  const [phrasesOf, setPhrasesOf] = useState<string | null>(null)
  /** a reworded text and what it was, by mode + ':' + id, to take the rewording back */
  const [reworded, setReworded] = useState<Record<string, { old: string; now: string }>>({})
  const [sending, setSending] = useState(false)
  const direct = useDirectTransferProgress('neis-record')
  const [sendNote, setSendNote] = useState<{
    mode: RecordMode
    ok: boolean
    text: string
    pkgText: string
  } | null>(null)

  const work = works[mode]
  const webBehavior = isWebEdition() && mode === 'behavior'
  const goal = isWebEdition() ? target(draftKey(mode, work)) : null
  const resultName = RESULT_NAME[mode]
  const modeBusy = busy[mode]
  const anyBusy = modeBusy.length > 0

  // [웹앱에서 가져오기] in the extension takes the open class's texts once they can be sent
  const offered = useRef<() => OfferedWork | null>(() => null)
  useEffect(() => {
    offered.current = () =>
      recordSendProblem(mode, work)
        ? null
        : { feature: NEIS_RECORD, text: JSON.stringify(recordPackageFromWork(mode, work)) }
  }, [mode, work])
  useEffect(() => (isWebEdition() ? offerWork(() => offered.current()) : undefined), [])

  const patch = (m: RecordMode, change: (w: Work) => Work) => {
    workRevision.current[m] += 1
    setSendNote(null)
    setWorks((prev) => ({ ...prev, [m]: change(prev[m]) }))
  }
  const patchStudent = (m: RecordMode, id: string, fields: Partial<StudentFields>) =>
    patch(m, (w) => ({
      ...w,
      students: w.students.map((s) => (s.id === id ? { ...s, ...fields } : s)),
    }))
  const patchInfo = (fields: Partial<CommonInfo>) =>
    patch(mode, (w) => ({ ...w, info: { ...w.info, ...fields } }))

  // the length, the instruction and the common information come back on the next visit;
  // the students are kept only when the teacher saves them
  const settings = JSON.stringify({
    subject: {
      length: works.subject.length,
      instructions: works.subject.instructions,
      info: works.subject.info,
    },
    behavior: { length: works.behavior.length, instructions: works.behavior.instructions },
    activity: {
      length: works.activity.length,
      instructions: works.activity.instructions,
      info: works.activity.info,
    },
  })
  useEffect(() => {
    try {
      localStorage.setItem(SETTINGS_KEY, settings)
    } catch {
      // a full or closed storage: the page still works
    }
  }, [settings])

  const infoProblem = (m: RecordMode, info: CommonInfo): string | null =>
    m === 'subject' ? commonProblem(info) : m === 'activity' ? activityProblem(info) : null
  const problem = infoProblem(mode, work.info)
  const limit = byteLimit(mode, work.info)

  // The similarity check runs once the texts are done: right after a run (or a tab switch), and
  // a moment after the teacher stops typing. While the AI is writing nothing is compared.
  const liveKey =
    mode + '\u0002' + work.students.map((s) => s.id + '\u0000' + s.result).join('\u0001')
  const [checkedKey, setCheckedKey] = useState(liveKey)
  const settleNow = useRef(false)
  const checkedMode = useRef(mode)
  useEffect(() => {
    if (anyBusy) {
      settleNow.current = true
      return
    }
    const now = settleNow.current || checkedMode.current !== mode
    settleNow.current = false
    checkedMode.current = mode
    const timer = setTimeout(() => setCheckedKey(liveKey), now ? 0 : SIMILARITY_SETTLE_MS)
    return () => clearTimeout(timer)
  }, [liveKey, anyBusy, mode])

  // each written text against the others: the closest one beside the bytes, and from WARN_FLOOR
  // a warning under the text
  const { closest, alike } = useMemo(() => {
    const written = textsOf(work).filter((e) => e.text)
    const pairs = written.length < 2 ? [] : similarPairs(written, 0)
    const byId = <T,>(map: Map<number, Warning>, pick: (w: Warning) => T) =>
      new Map([...map].map(([index, w]) => [written[index].id, pick(w)] as const))
    return {
      closest: byId(warningsOf(pairs), (w) => ({
        name: written[w.other].name,
        percent: w.percent,
      })),
      alike: byId(warningsOf(pairs.filter((p) => p.percent >= WARN_FLOOR)), (w) => ({
        name: written[w.other].name,
        percent: w.percent,
        count: w.count,
      })),
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- counted once the texts settle
  }, [checkedKey])
  const highest = Math.max(0, ...[...closest.values()].map((c) => c.percent))

  /* ---------------------------------------------------------------- writing */

  /** one AI request of a tab, under an id [멈추기] can call off */
  const tracked = async <T,>(m: RecordMode, run: (id: string) => Promise<T>): Promise<T> => {
    const id = crypto.randomUUID()
    inflight.current[m].add(id)
    try {
      const out = await run(id)
      // a stream called off ends with what came so far: that is no entry
      if (calledOff.current.has(id)) throw new Stopped()
      return out
    } catch (error) {
      if (calledOff.current.has(id)) throw new Stopped()
      throw error
    } finally {
      inflight.current[m].delete(id)
      calledOff.current.delete(id)
    }
  }

  /**
   * [멈추기]: no student is started after this, and the ones being written are called off (a
   * run on a connected AI asks three at once: waiting for them took half a minute, and they
   * were written)
   */
  const stopMode = (m: RecordMode) => {
    stop.current[m] = true
    for (const id of inflight.current[m]) {
      calledOff.current.add(id)
      cancelRecordAi(id)
    }
  }

  const invalidateWork = (m: RecordMode) => {
    revision.current[m] += 1
    stopMode(m)
    pending.current[m].clear()
    wholePending.current[m] = false
    setBusy((prev) => ({ ...prev, [m]: [] }))
    setRunning((prev) => ({ ...prev, [m]: false }))
    setReworded((prev) =>
      Object.fromEntries(Object.entries(prev).filter(([key]) => !key.startsWith(m + ':'))),
    )
    setSendNote(null)
  }

  useEffect(
    () => () => {
      for (const m of ['subject', 'behavior', 'activity'] as const) {
        revision.current[m] += 1
        stop.current[m] = true
        for (const id of inflight.current[m]) {
          calledOff.current.add(id)
          cancelRecordAi(id)
        }
      }
    },
    [],
  )

  const writeOne = async (m: RecordMode, student: Student, id: string): Promise<string> => {
    const w = worksRef.current[m]
    const order = w.students.findIndex((s) => s.id === student.id) + 1 || undefined
    const draft = isWebEdition() ? webDraft(m, w, student) : undefined
    const compact = draft
      ? undefined
      : {
          system: COMPACT_SYSTEM,
          text: compactRequest(m, w.info, w.length, w.instructions, student),
          examples: compactExamples(m),
        }
    const [system, text] =
      m === 'subject'
        ? [SUBJECT_SYSTEM, subjectRequest(w.info, w.length, w.instructions, student, order)]
        : m === 'activity'
          ? [ACTIVITY_SYSTEM, activityRequest(w.info, w.length, w.instructions, student, order)]
          : [BEHAVIOR_SYSTEM, behaviorRequest(w.length, w.instructions, student, order)]
    const reply = await askRecordAi(system, text, id, compact, draft)
    const out = draft ? cleanDraft(reply) : cleanReply(reply)
    if (!out) throw new Error('AI가 빈 답을 보냈어요. 다시 해 주세요.')
    if (draft && !fits(draft, out)) throw new Error(behaviorText(lang, 'invalid'))
    return out
  }

  const generate = async (m: RecordMode, targets: Student[], whole: boolean) => {
    {
      const found = infoProblem(m, worksRef.current[m].info)
      if (found) {
        setShowProblem(true)
        return say(found, true)
      }
    }
    if (targets.length === 0) {
      return say(
        m === 'behavior' ? '관찰 기록을 입력한 학생이 없어요.' : '생성할 학생이 없어요.',
        true,
      )
    }
    const ids = targets.map((s) => s.id)
    if (wholePending.current[m] || ids.some((id) => pending.current[m].has(id))) return
    const button = whole ? 'generate-all:' + m : 'generate:' + m + ':' + ids[0]
    if (!takeAiTurn(button, whole ? CLASS_AI_WAIT_MS : STUDENT_AI_WAIT_MS)) return
    const currentRevision = revision.current[m]
    ids.forEach((id) => pending.current[m].add(id))
    if (whole) wholePending.current[m] = true
    stop.current[m] = false
    setBusy((prev) => ({ ...prev, [m]: [...pending.current[m]] }))
    if (whole) setRunning((prev) => ({ ...prev, [m]: true }))
    let done = 0
    let failed = 0
    let edited = 0
    let streak = 0
    let firstError = ''
    try {
      const fullClass =
        isWebEdition() &&
        m === 'behavior' &&
        (worksRef.current[m].length === 'medium' || worksRef.current[m].length === 'long') &&
        document.querySelector('meta[name="web-behavior-parallel"][content="24"]')
      const parallel = fullClass ? 24 : (studentsAtOnceOverride ?? (await studentsAtOnce()))
      if (currentRevision !== revision.current[m] || stop.current[m]) return
      await runPool(
        targets,
        parallel,
        async (student) => {
          try {
            const before = worksRef.current[m]
            const currentStudent = before.students.find((s) => s.id === student.id)
            if (!currentStudent) return
            const inputs = generationInputs(before, currentStudent)
            const result = await tracked(m, (id) => writeOne(m, currentStudent, id))
            if (currentRevision !== revision.current[m]) return
            const latest = worksRef.current[m]
            const latestStudent = latest.students.find((s) => s.id === student.id)
            if (!latestStudent || generationInputs(latest, latestStudent) !== inputs) {
              edited += 1
              return
            }
            patchStudent(m, student.id, { result })
            done += 1
            streak = 0
          } catch (error) {
            if (currentRevision !== revision.current[m]) return
            if (error instanceof Stopped) return
            failed += 1
            streak += 1
            firstError ||= error instanceof Error ? error.message : String(error)
            // the AI is not answering at all: the rest of the class would fail the same way
            if (streak >= 2) stop.current[m] = true
          } finally {
            if (currentRevision === revision.current[m]) {
              pending.current[m].delete(student.id)
              setBusy((prev) => ({ ...prev, [m]: [...pending.current[m]] }))
            }
          }
        },
        () => stop.current[m] || currentRevision !== revision.current[m],
      )
    } catch (error) {
      firstError ||= error instanceof Error ? error.message : String(error)
    } finally {
      if (currentRevision === revision.current[m]) {
        ids.forEach((id) => pending.current[m].delete(id))
        setBusy((prev) => ({ ...prev, [m]: [...pending.current[m]] }))
        if (whole) {
          wholePending.current[m] = false
          setRunning((prev) => ({ ...prev, [m]: false }))
        }
      }
    }
    if (currentRevision !== revision.current[m]) return
    const name = RESULT_NAME[m]
    if (done === 0)
      return say(
        firstError ||
          (edited > 0
            ? '입력한 내용이 수정되어 이전 AI 응답을 반영하지 않았어요.'
            : name + ' 생성을 멈췄어요.'),
        true,
      )
    const left = targets.length - done
    say(
      done +
        '명의 ' +
        name +
        '을 만들었어요.' +
        (failed > 0 ? ' ' + failed + '명은 만들지 못했어요. ' + firstError : '') +
        (edited > 0 ? ' ' + edited + '명은 입력이 수정되어 이전 응답을 반영하지 않았어요.' : '') +
        (left > failed + edited ? ' ' + (left - failed - edited) + '명은 멈춰서 남았어요.' : ''),
      failed > 0 || edited > 0,
    )
  }

  const generateOne = (student: Student) => {
    if (mode === 'behavior' && !student.notes.trim()) {
      return say('학생 관찰 및 특성 기록을 먼저 입력해 주세요.', true)
    }
    void generate(mode, [student], false)
  }

  // a whole-class run writes the students who have nothing yet; once everyone has a
  // text it writes them all again
  const writable = work.students.filter((s) => mode !== 'behavior' || s.notes.trim())
  const unwritten = writable.filter((s) => !s.result.trim())
  const wholeTargets = unwritten.length > 0 ? unwritten : writable
  const wholeLabel =
    unwritten.length === 0 && writable.length > 0
      ? '전체 다시 생성'
      : unwritten.length < writable.length
        ? '남은 ' + unwritten.length + '명 생성'
        : '전체 ' + resultName + ' 생성'

  /* ---------------------------------------------------------------- similarity */

  /** the other students' texts a text reads like (what a rewording steers away from) */
  const alikeTexts = (m: RecordMode, id: string, text: string): string[] =>
    worksRef.current[m].students
      .filter((s) => s.id !== id)
      .map((s) => s.result.trim())
      .filter((t) => t && similarity(text, t) >= REWORD_FLOOR)

  /** reword one student's text away from the texts it reads like; resolves to what is left */
  const rewordOne = async (m: RecordMode, id: string): Promise<number> => {
    const currentRevision = revision.current[m]
    const text = worksRef.current[m].students.find((s) => s.id === id)?.result.trim() ?? ''
    if (!text) return 0
    const others = alikeTexts(m, id, text)
    const reply = await tracked(m, (requestId) => rewordWithAi(text, others, requestId))
    if (currentRevision !== revision.current[m]) throw new Stopped()
    // A teacher may have corrected this text while the rewording was in flight.
    if (worksRef.current[m].students.find((s) => s.id === id)?.result.trim() !== text)
      throw new Stopped()
    const key = m + ':' + id
    // a second rewording still takes back to the text before the first one
    setReworded((prev) => ({
      ...prev,
      [key]: { old: prev[key] && prev[key].now === text ? prev[key].old : text, now: reply },
    }))
    patchStudent(m, id, { result: reply })
    // the next rewording in a run compares against this text
    worksRef.current = {
      ...worksRef.current,
      [m]: {
        ...worksRef.current[m],
        students: worksRef.current[m].students.map((s) =>
          s.id === id ? { ...s, result: reply } : s,
        ),
      },
    }
    return Math.max(0, ...others.map((t) => similarity(reply, t)))
  }

  const reword = async (m: RecordMode, id: string, name: string) => {
    if (pending.current[m].has(id) || wholePending.current[m]) return
    if (!takeAiTurn('reword:' + m + ':' + id, STUDENT_AI_WAIT_MS)) return
    const currentRevision = revision.current[m]
    pending.current[m].add(id)
    setBusy((prev) => ({ ...prev, [m]: [...pending.current[m]] }))
    try {
      const left = await rewordOne(m, id)
      if (currentRevision !== revision.current[m]) return
      say(
        name +
          '의 글 표현을 바꿨어요. ' +
          (left >= WARN_FLOOR
            ? '아직 ' + left + '% 겹쳐요. 한 번 더 바꿔 보세요.'
            : '내용이 그대로인지 읽어 보세요.'),
        left >= WARN_FLOOR,
      )
    } catch (error) {
      if (currentRevision === revision.current[m] && !(error instanceof Stopped)) {
        say(error instanceof Error ? error.message : String(error), true)
      }
    } finally {
      if (currentRevision === revision.current[m]) {
        pending.current[m].delete(id)
        setBusy((prev) => ({ ...prev, [m]: [...pending.current[m]] }))
      }
    }
  }

  /** reword the later text of every pair that reads alike, one after another */
  const rewordAll = async (m: RecordMode) => {
    if (wholePending.current[m] || pending.current[m].size > 0) return
    const list = textsOf(worksRef.current[m])
    const ids = rewordTargets(list, WARN_FLOOR).map((i) => list[i].id)
    if (ids.length === 0) return
    if (!takeAiTurn('reword-all:' + m, CLASS_AI_WAIT_MS)) return
    const currentRevision = revision.current[m]
    wholePending.current[m] = true
    ids.forEach((id) => pending.current[m].add(id))
    stop.current[m] = false
    setBusy((prev) => ({ ...prev, [m]: [...pending.current[m]] }))
    setRunning((prev) => ({ ...prev, [m]: true }))
    let done = 0
    let unchanged = 0
    let failed = ''
    try {
      for (const id of ids) {
        if (stop.current[m] || currentRevision !== revision.current[m]) break
        try {
          await rewordOne(m, id)
          done += 1
        } catch (error) {
          if (error instanceof Stopped) break
          const message = error instanceof Error ? error.message : String(error)
          // a text the AI handed back as it was: the others can still be reworded
          if (message === NOT_REWORDED) {
            unchanged += 1
            continue
          }
          failed = message
          break
        } finally {
          if (currentRevision === revision.current[m]) {
            pending.current[m].delete(id)
            setBusy((prev) => ({ ...prev, [m]: [...pending.current[m]] }))
          }
        }
      }
    } finally {
      if (currentRevision === revision.current[m]) {
        ids.forEach((id) => pending.current[m].delete(id))
        wholePending.current[m] = false
        setBusy((prev) => ({ ...prev, [m]: [...pending.current[m]] }))
        setRunning((prev) => ({ ...prev, [m]: false }))
      }
    }
    if (currentRevision !== revision.current[m]) return
    const left = warnings(textsOf(worksRef.current[m]), WARN_FLOOR).size
    say(
      done +
        '명의 글 표현을 바꿨어요. ' +
        (unchanged > 0
          ? unchanged + '명은 AI가 같은 글을 돌려줘 그대로예요. 직접 고쳐 주세요. '
          : '') +
        (failed || (left > 0 ? '아직 ' + left + '명의 글이 겹쳐요.' : '이제 겹치는 글이 없어요.')),
      Boolean(failed) || left > 0 || unchanged > 0,
    )
  }

  const takeBack = (m: RecordMode, id: string) => {
    const key = m + ':' + id
    const was = reworded[key]
    if (!was) return
    patchStudent(m, id, { result: was.old })
    setReworded((prev) => {
      const next = { ...prev }
      delete next[key]
      return next
    })
  }

  /* ---------------------------------------------------------------- students */

  const setCount = (raw: string) => {
    setCountText(null)
    const count = parseInt(raw, 10)
    if (!Number.isFinite(count) || count < 1) return
    const wanted = Math.min(count, MAX_STUDENTS)
    if (wanted === work.students.length) return
    const next = resizeStudents(work.students, wanted, newStudent)
    invalidateWork(mode)
    patch(mode, (w) => ({ ...w, students: next }))
    if (next.length > wanted) say('내용이 있는 학생은 지우지 않았어요.')
    else if (count > MAX_STUDENTS) say('한 번에 ' + MAX_STUDENTS + '명까지 쓸 수 있어요.')
  }

  const removeStudent = (id: string) => {
    invalidateWork(mode)
    patch(mode, (w) => {
      const students = w.students.filter((s) => s.id !== id)
      return { ...w, students: students.length > 0 ? students : [newStudent()] }
    })
  }

  const clearStudents = () => {
    invalidateWork(mode)
    patch(mode, (w) => ({ ...w, students: [newStudent()] }))
    setClearOpen(false)
    say('학생 목록을 비웠어요.')
  }

  const setAllLevels = (level: Level) => {
    patch('subject', (w) => ({ ...w, students: w.students.map((s) => ({ ...s, level })) }))
    say("모든 학생의 성취 수준을 '" + level + "'(으)로 맞췄어요.")
  }

  const loadRoster = async () => {
    if (rosterPending.current) return
    const api = window.aiOffice
    if (typeof api?.readCartFile !== 'function') {
      return say('이 화면에서는 파일을 읽을 수 없어요.', true)
    }
    rosterPending.current = true
    const currentImport = ++importRevision.current
    const currentMode = mode
    const currentRevision = revision.current[mode]
    setReadingRoster(true)
    try {
      const result = await api.readCartFile('excel')
      if (
        currentRevision !== revision.current[currentMode] ||
        currentImport !== importRevision.current
      )
        return
      if (!result) return
      if (!result.ok) return say(result.error, true)
      if (result.kind !== 'text') return
      const all = rosterNames(result.text, Number.MAX_SAFE_INTEGER)
      const names = all.slice(0, MAX_STUDENTS)
      if (names.length === 0) {
        return say("파일에서 '성명'이나 '이름' 칸을 찾지 못했어요.", true)
      }
      invalidateWork(currentMode)
      patch(currentMode, (w) => ({
        ...w,
        students: resizeStudents(w.students, names.length, newStudent).map((s, i) =>
          i < names.length ? { ...s, name: names[i] } : s,
        ),
      }))
      say(
        names.length +
          '명의 이름을 불러왔어요.' +
          (all.length > names.length
            ? ' 명렬표에 ' + all.length + '명이 있어 앞의 ' + MAX_STUDENTS + '명만 넣었어요.'
            : ''),
        all.length > names.length,
      )
    } catch (error) {
      if (
        currentRevision === revision.current[currentMode] &&
        currentImport === importRevision.current
      ) {
        say(error instanceof Error ? error.message : String(error), true)
      }
    } finally {
      rosterPending.current = false
      setReadingRoster(false)
    }
  }

  const loadCsv = async (file: File) => {
    const currentImport = ++importRevision.current
    const currentMode = mode
    const currentRevision = revision.current[mode]
    try {
      const all = studentsFromCsv(
        decodeCsvBytes(new Uint8Array(await file.arrayBuffer())),
        currentMode,
        Number.MAX_SAFE_INTEGER,
      )
      if (
        currentRevision !== revision.current[currentMode] ||
        currentImport !== importRevision.current
      )
        return
      const rows = all.slice(0, MAX_STUDENTS)
      if (rows.length === 0) return say('파일에 학생 내용이 없어요.', true)
      invalidateWork(currentMode)
      patch(currentMode, (w) => ({ ...w, students: rows.map((row) => newStudent(row)) }))
      setLoadOpen(false)
      say(
        rows.length +
          '명의 내용을 불러왔어요.' +
          (all.length > rows.length
            ? ' 파일에 ' + all.length + '명이 있어 앞의 ' + MAX_STUDENTS + '명만 넣었어요.'
            : ''),
        all.length > rows.length,
      )
    } catch (error) {
      if (
        currentRevision === revision.current[currentMode] &&
        currentImport === importRevision.current
      ) {
        say(error instanceof Error ? error.message : 'CSV 파일을 읽지 못했어요.', true)
      }
    }
  }

  const saveCsv = (text: string, name: string) =>
    downloadBlob(new Blob(['\uFEFF' + text], { type: 'text/csv;charset=utf-8;' }), name)

  const downloadCsv = () => {
    if (!work.students.some(hasContent)) {
      return say('이름이나 내용이 있는 학생이 없어요.', true)
    }
    saveCsv(studentsToCsv(work.students, mode), CSV_NAME[mode])
  }

  const sendToNeis = async () => {
    if (sendingPending.current) return
    const found = recordSendProblem(mode, work)
    if (found) return say(found, true)
    const pkgText = JSON.stringify(recordPackageFromWork(mode, work))
    const currentRevision = revision.current[mode]
    const currentWorkRevision = workRevision.current[mode]
    const web = isWebEdition()
    const api = window.aiOffice
    sendingPending.current = true
    setSending(true)
    setSendNote(null)
    const requestId = !web && typeof api?.directTransfer === 'function' ? direct.start() : undefined
    let ok = false
    try {
      const out = await sendRecord(pkgText, {
        web,
        directTransfer: requestId
          ? (feature, text) => api.directTransfer(feature, text, requestId)
          : undefined,
        runtime: (window as unknown as { chrome?: { runtime?: never } }).chrome?.runtime,
      })
      ok = out.ok
      if (currentRevision !== revision.current[mode]) return
      if (currentWorkRevision !== workRevision.current[mode]) {
        say('전송 중 글이 수정되었어요. 나이스에서 이전 내용의 전송 여부를 확인해 주세요.', true)
        return
      }
      setSendNote({ mode, ok: out.ok, text: out.message, pkgText })
    } catch (error) {
      if (currentRevision === revision.current[mode]) {
        const message =
          currentWorkRevision === workRevision.current[mode]
            ? error instanceof Error
              ? error.message
              : String(error)
            : '전송 중 글이 수정되었어요. 나이스 전송 결과를 확인한 뒤 다시 시도해 주세요.'
        say(message, true)
      }
    } finally {
      if (requestId) direct.finish(requestId, ok)
      sendingPending.current = false
      setSending(false)
    }
  }

  /* ---------------------------------------------------------------- saved work */

  const storeSessions = (next: SavedSession[]): boolean => {
    try {
      localStorage.setItem(SESSIONS_KEY, JSON.stringify(next))
      setSessions(next)
      return true
    } catch {
      say('저장하지 못했어요. 저장 공간을 확인해 주세요.', true)
      return false
    }
  }

  const saveSession = () => {
    const session: SavedSession = {
      id: newId(),
      mode,
      title: sessionTitle(mode, work),
      savedAt: new Date().toISOString(),
      work,
    }
    if (storeSessions([session, ...sessions].slice(0, MAX_SESSIONS))) {
      say('지금 작업을 이 기기에 저장했어요. [불러오기]에서 다시 열 수 있어요.')
    }
  }

  const openSession = (session: SavedSession) => {
    invalidateWork(session.mode)
    const students = session.work.students.length > 0 ? session.work.students : [newStudent()]
    patch(session.mode, () => ({ ...session.work, students }))
    setMode(session.mode)
    setListOpen(false)
    say('"' + session.title + '" 작업을 불러왔어요.')
  }

  /* ---------------------------------------------------------------- screen */

  return (
    <div className="sf-page sr-page">
      <div className="sf-page-bar">
        <Back onClick={onBack} label={backLabel} />
        {showAiPicker && <SpecialAiPicker />}
      </div>
      <header className="sf-page-head">
        <span className="sf-card-icon">
          <RecordIcon />
        </span>
        <div className="sf-page-title">
          <h1>생기부</h1>
          <p>
            과제와 성취 수준, 활동, 관찰 기록을 넣으면 AI가 나이스에 넣을 세특·행발·창체 초안을
            써요.
          </p>
        </div>
        <FeatureVideoButton video={RECORD_VIDEO} variant="highlight" label="사용법 동영상" />
        <div
          className="sf-save"
          role="group"
          aria-label="임시 저장"
          title="작업 내용은 이 기기에만 저장해요."
        >
          <button type="button" data-testid="record-save" onClick={saveSession}>
            임시 저장
          </button>
          <button type="button" data-testid="record-open-list" onClick={() => setListOpen(true)}>
            불러오기{sessions.length > 0 ? ' (' + sessions.length + ')' : ''}
          </button>
        </div>
      </header>

      <div className="sr-tabs" role="tablist" aria-label="생기부 항목">
        {MODES.map((m) => (
          <button
            key={m.id}
            type="button"
            role="tab"
            aria-selected={mode === m.id}
            className={'sr-tab' + (mode === m.id ? ' is-on' : '')}
            data-testid={'record-tab-' + m.id}
            onClick={() => {
              setMode(m.id)
              setCountText(null)
            }}
          >
            <b>{m.label}</b>
            <small>{m.long}</small>
          </button>
        ))}
      </div>

      <>
        <p className="sr-note">
          AI가 쓴 글은 초안이에요. 나이스에 넣기 전에 꼭 읽고 고쳐 주세요. 학생 이름은 AI에 보내지
          않고, 관찰 기록과{' '}
          {webBehavior
            ? behaviorText(lang, 'shared')
            : mode === 'behavior'
              ? '지시사항'
              : '공통 정보'}
          만 보내요.
        </p>

        <div className="sf-stack">
          <section className="sf-box" aria-labelledby="sr-setting-title">
            <div className="sf-box-head">
              <div>
                <h2 id="sr-setting-title">생성 설정</h2>
                <p className="sf-box-sub">길이와 지시사항은 다음에 열 때도 그대로 있어요.</p>
              </div>
            </div>
            <div className="sf-field">
              <span>{resultName} 길이</span>
              <Segs
                label={resultName + ' 길이'}
                options={LENGTHS}
                value={work.length}
                onPick={(length) => patch(mode, (w) => ({ ...w, length }))}
                testId="record-length"
              />
              {goal && (
                <p className="sf-box-sub" data-testid="record-draft-target" aria-live="polite">
                  {behaviorText(lang, 'target', {
                    bytes: `${goal.min}~${goal.max}`,
                    count: goal.from === goal.to ? goal.from : `${goal.from}~${goal.to}`,
                  })}
                </p>
              )}
            </div>
            {webBehavior && (
              <label className="sf-field">
                <span>{behaviorText(lang, 'grade')}</span>
                <select
                  data-testid="record-behavior-grade"
                  value={work.info.grade}
                  onChange={(e) => patchInfo({ grade: e.target.value })}
                >
                  <option value="">{behaviorText(lang, 'none')}</option>
                  {elementaryGrades.map((n) => (
                    <option key={n} value={n}>
                      {behaviorText(lang, 'year', { n })}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <label className="sf-field">
              <span>AI에게 더 일러 둘 말 (선택)</span>
              <textarea
                rows={2}
                data-testid="record-instructions"
                value={work.instructions}
                onChange={(e) => patch(mode, (w) => ({ ...w, instructions: e.target.value }))}
                placeholder="예: 학생의 창의성이 드러나도록 써 줘. 협동심과 관련된 내용을 꼭 넣어 줘."
              />
            </label>
          </section>

          {mode === 'subject' && (
            <section className="sf-box" aria-labelledby="sr-info-title">
              <div className="sf-box-head">
                <div>
                  <h2 id="sr-info-title">공통 정보</h2>
                  <p className="sf-box-sub">모든 학생의 세특에 함께 쓰는 수업 정보예요.</p>
                </div>
              </div>
              <div className="sr-grid">
                <label className="sf-field">
                  <span>학교급</span>
                  <select
                    data-testid="record-school"
                    value={work.info.schoolLevel}
                    aria-invalid={showProblem && !work.info.schoolLevel ? true : undefined}
                    onChange={(e) => patchInfo({ schoolLevel: e.target.value as SchoolLevel | '' })}
                  >
                    <option value="">학교급 선택</option>
                    {SCHOOL_LEVELS.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.label}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="sf-field">
                  <span>학년 (선택)</span>
                  <input
                    data-testid="record-subject-grade"
                    value={work.info.grade}
                    onChange={(e) => patchInfo({ grade: e.target.value })}
                    placeholder="예: 3"
                  />
                </label>
                <label className="sf-field">
                  <span>과목</span>
                  <select
                    data-testid="record-subject"
                    value={work.info.subject}
                    aria-invalid={
                      showProblem && !work.info.subject && !work.info.customSubject.trim()
                        ? true
                        : undefined
                    }
                    onChange={(e) => patchInfo({ subject: e.target.value })}
                  >
                    <option value="">과목 선택</option>
                    {SUBJECTS.map((s) => (
                      <option key={s} value={s}>
                        {s}
                      </option>
                    ))}
                    <option value={CUSTOM_SUBJECT}>직접 입력</option>
                  </select>
                </label>
                {work.info.subject === CUSTOM_SUBJECT && (
                  <label className="sf-field">
                    <span>과목 이름</span>
                    <input
                      data-testid="record-subject-custom"
                      value={work.info.customSubject}
                      aria-invalid={
                        showProblem && !work.info.customSubject.trim() ? true : undefined
                      }
                      onChange={(e) => patchInfo({ customSubject: e.target.value })}
                      placeholder="과목 이름을 입력하세요"
                    />
                  </label>
                )}
                <label className="sf-field sr-span-2">
                  <span>단원 (선택)</span>
                  <input
                    data-testid="record-unit"
                    value={work.info.unitName}
                    onChange={(e) => patchInfo({ unitName: e.target.value })}
                    placeholder="예: 문학의 이해"
                  />
                </label>
              </div>
              <label className="sf-field">
                <span>과제 설명</span>
                <textarea
                  rows={3}
                  data-testid="record-assignment"
                  value={work.info.assignmentDesc}
                  aria-invalid={showProblem && !work.info.assignmentDesc.trim() ? true : undefined}
                  onChange={(e) => patchInfo({ assignmentDesc: e.target.value })}
                  placeholder="학생들이 한 과제나 활동을 설명해 주세요."
                />
              </label>
              <label className="sf-field">
                <span>관련 성취기준</span>
                <textarea
                  rows={2}
                  data-testid="record-standard"
                  value={work.info.achievementStandard}
                  aria-invalid={
                    showProblem && !work.info.achievementStandard.trim() ? true : undefined
                  }
                  onChange={(e) => patchInfo({ achievementStandard: e.target.value })}
                  placeholder="예: [10국01-01] 읽기의 즐거움과 중요성을 깨닫고 읽기를 생활화하는 태도를 지닌다."
                />
              </label>
              {showProblem && problem && <em className="sf-error sr-problem">{problem}</em>}
            </section>
          )}

          {mode === 'activity' && (
            <section className="sf-box" aria-labelledby="sr-activity-title">
              <div className="sf-box-head">
                <div>
                  <h2 id="sr-activity-title">활동 정보</h2>
                  <p className="sf-box-sub">
                    학생들이 이 영역에서 함께 한 활동이에요. 영역마다 따로 써서 나이스의 그 영역
                    칸에 넣어요.
                  </p>
                </div>
              </div>
              <div className="sr-grid">
                <label className="sf-field">
                  <span>학교급</span>
                  <select
                    data-testid="record-activity-school"
                    value={work.info.schoolLevel}
                    aria-invalid={showProblem && !work.info.schoolLevel ? true : undefined}
                    onChange={(e) => {
                      const schoolLevel = e.target.value as SchoolLevel | ''
                      // an area the new school level does not have is cleared
                      const keep = activityAreas(schoolLevel).some((a) => a.id === work.info.area)
                      patchInfo({ schoolLevel, area: keep ? work.info.area : '' })
                    }}
                  >
                    <option value="">학교급 선택</option>
                    {SCHOOL_LEVELS.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.label}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="sf-field">
                  <span>학년 (선택)</span>
                  <input
                    data-testid="record-activity-grade"
                    value={work.info.grade}
                    onChange={(e) => patchInfo({ grade: e.target.value })}
                    placeholder="예: 2"
                  />
                </label>
                <label className="sf-field">
                  <span>영역</span>
                  <select
                    data-testid="record-area"
                    value={work.info.area}
                    disabled={!work.info.schoolLevel}
                    aria-invalid={showProblem && !work.info.area ? true : undefined}
                    onChange={(e) => patchInfo({ area: e.target.value as ActivityArea | '' })}
                  >
                    <option value="">
                      {work.info.schoolLevel ? '영역 선택' : '학교급을 먼저 골라 주세요'}
                    </option>
                    {activityAreas(work.info.schoolLevel).map((a) => (
                      <option key={a.id} value={a.id}>
                        {areaLabel({ ...work.info, area: a.id })}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="sf-field">
                  <span>활동명 (선택)</span>
                  <input
                    data-testid="record-activity-name"
                    value={work.info.activityName}
                    onChange={(e) => patchInfo({ activityName: e.target.value })}
                    placeholder="예: 과학탐구반, 학급 자치회의"
                  />
                </label>
              </div>
              <label className="sf-field">
                <span>활동 내용</span>
                <textarea
                  rows={3}
                  data-testid="record-activity-content"
                  value={work.info.activityContent}
                  aria-invalid={showProblem && !work.info.activityContent.trim() ? true : undefined}
                  onChange={(e) => patchInfo({ activityContent: e.target.value })}
                  placeholder="예: 학교 앞 하천의 수질을 4주 동안 측정하고 결과를 학급 게시판에 공유함."
                />
              </label>
              <p className="sf-box-sub" data-testid="record-activity-rule">
                {work.info.schoolLevel === 'elementary'
                  ? '초등학교는 자율·자치활동과 동아리활동을 한 칸에 쓰고, 글자 수 제한이 없어요.'
                  : '중·고등학교는 영역마다 500자(1,500바이트)까지 써요. 2026학년도 3학년은 자율·자치활동 대신 자율활동으로 적어요.'}{' '}
                창체는 내장 똑딱AI가 배운 예시가 아직 적은 항목이라, 초안을 꼭 읽고 고쳐 주세요.
              </p>
              {showProblem && problem && <em className="sf-error sr-problem">{problem}</em>}
            </section>
          )}

          <section className="sf-box" aria-labelledby="sr-students-title">
            <div className="sf-box-head">
              <div>
                <h2 id="sr-students-title">학생</h2>
                <p className="sf-box-sub">
                  {mode === 'subject'
                    ? '학생마다 성취 수준을 고르고, 눈에 띈 점이 있으면 적어 주세요.'
                    : mode === 'activity'
                      ? '학생마다 맡은 역할이나 눈에 띈 점이 있으면 적어 주세요.'
                      : '학생마다 평소 모습과 관찰한 내용을 적어 주세요.'}
                </p>
              </div>
              <div className="sf-btn-row">
                <button
                  type="button"
                  className="sf-text-btn"
                  data-testid="record-clear"
                  disabled={anyBusy}
                  onClick={() =>
                    work.students.some(hasContent) ? setClearOpen(true) : clearStudents()
                  }
                >
                  학생 목록 비우기
                </button>
              </div>
            </div>

            <div className="sr-toolbar">
              <label className="sr-count">
                <span>학생 수</span>
                <input
                  inputMode="numeric"
                  data-testid="record-count"
                  aria-label="학생 수"
                  value={countText ?? String(work.students.length)}
                  onChange={(e) => setCountText(e.target.value.replace(/\D/g, '').slice(0, 2))}
                  onBlur={(e) => setCount(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') e.currentTarget.blur()
                  }}
                />
                <span>명</span>
              </label>
              <button
                type="button"
                className="sf-secondary sf-sm"
                data-testid="record-roster"
                disabled={readingRoster}
                onClick={() => void loadRoster()}
              >
                {readingRoster && <span className="sf-spinner" aria-hidden="true" />}
                명렬표 불러오기
              </button>
              <button
                type="button"
                className="sf-secondary sf-sm"
                data-testid="record-load"
                onClick={() => setLoadOpen(true)}
              >
                내용 불러오기
              </button>
              <span className="sr-toolbar-gap" />
              <button
                type="button"
                className="sf-secondary sf-sm"
                data-testid="record-download"
                onClick={downloadCsv}
              >
                CSV 저장
              </button>
              <button
                type="button"
                className="sf-secondary sf-sm"
                data-testid="record-send"
                disabled={sending || anyBusy}
                onClick={() => void sendToNeis()}
              >
                {sending && <span className="sf-spinner" aria-hidden="true" />}
                나이스로 보내기
              </button>
              {running[mode] ? (
                <button
                  type="button"
                  className="sf-secondary sf-sm sf-danger"
                  data-testid="record-stop"
                  onClick={() => stopMode(mode)}
                >
                  <span className="sf-spinner" aria-hidden="true" />
                  멈추기 ({modeBusy.length}명 남음)
                </button>
              ) : (
                <button
                  type="button"
                  className="sf-primary sf-sm"
                  data-testid="record-generate-all"
                  disabled={anyBusy || aiWaitLeft('generate-all:' + mode) > 0}
                  onClick={() => void generate(mode, wholeTargets, true)}
                >
                  {wholeLabel}
                  {waitText('generate-all:' + mode)}
                </button>
              )}
            </div>

            {sending && !isWebEdition() && direct.progress && (
              <DirectTransferControls
                feature="neis-record"
                sending={sending}
                progress={direct.progress}
                onCancel={direct.cancel}
              />
            )}
            {sendNote && sendNote.mode === mode && (
              <div
                className={sendNote.ok ? 'sf-send-note' : 'sf-send-note sf-send-warn'}
                role="status"
                data-testid="record-send-note"
              >
                <p>{sendNote.text}</p>
                {isWebEdition() && <ExtensionSendGuide target="neis" />}
                {/* the web edition's message says so already */}
                {!isWebEdition() && (
                  <p className="sr-send-sub">
                    나이스 [저장]은 채운 내용을 확인한 뒤 선생님이 직접 눌러요.
                  </p>
                )}
                <div className="sf-btn-row">
                  {isWebEdition() && (
                    <button
                      type="button"
                      className="sf-secondary sf-sm"
                      onClick={() =>
                        void copyText(sendNote.pkgText)
                          .then(() =>
                            say(
                              '복사했어요. 크롬 오른쪽 위의 똑딱작업실 확장 아이콘 → [복사했거나 파일로 받은 자료 넣기]에 붙여 넣어 주세요.',
                            ),
                          )
                          .catch(() => say('생기부 작업을 복사하지 못했어요.', true))
                      }
                    >
                      클립보드로 복사
                    </button>
                  )}
                  <button type="button" className="sf-text-btn" onClick={() => setSendNote(null)}>
                    닫기
                  </button>
                </div>
              </div>
            )}

            {mode === 'subject' && (
              <div className="sr-bulk">
                <span>성취 수준 한꺼번에 맞추기</span>
                <div
                  className="sr-segs is-small"
                  role="group"
                  aria-label="성취 수준 한꺼번에 맞추기"
                >
                  {LEVELS.map((level) => (
                    <button
                      key={level}
                      type="button"
                      className="sr-seg"
                      onClick={() => setAllLevels(level)}
                    >
                      {level}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {anyBusy && (
              <p className="sr-sim-wait" role="status" data-testid="record-similarity-wait">
                다 쓰면 겹치는 글을 한 번에 검사해요.
              </p>
            )}
            {!anyBusy && alike.size > 0 && (
              <div className="sr-sim-warn" role="status" data-testid="record-alike-summary">
                <p>
                  <b>{alike.size}명</b>의 글이 다른 학생의 글과 {WARN_FLOOR}% 이상 겹쳐요. 같은
                  문장이 여러 학생에게 들어가지 않게 표현을 바꿔 주세요.
                </p>
                <button
                  type="button"
                  className="sf-secondary sf-sm"
                  data-testid="record-reword-all"
                  disabled={anyBusy || aiWaitLeft('reword-all:' + mode) > 0}
                  onClick={() => void rewordAll(mode)}
                >
                  겹치는 글 한꺼번에 바꾸기
                  {waitText('reword-all:' + mode)}
                </button>
              </div>
            )}
            {!anyBusy && alike.size === 0 && closest.size > 1 && (
              <p className="sr-sim-ok" role="status" data-testid="record-similarity-ok">
                <b>많이 겹치는 글이 없어요.</b> {closest.size}명의 글을 서로 비교했어요(가장 높은{' '}
                {highest}%). {WARN_FLOOR}% 이상 겹치면 학생 카드에 알려 드려요.
              </p>
            )}

            <ol className="sr-students">
              {work.students.map((s, i) => {
                const writing = modeBusy.includes(s.id)
                const bytes = goal ? draftBytes(s.result) : neisBytes(s.result)
                const key = mode + ':' + s.id
                const warn = anyBusy ? undefined : alike.get(s.id)
                const near = anyBusy ? undefined : closest.get(s.id)
                // the rewording is undone only while the text is still what the AI gave
                const undo = reworded[key] && reworded[key].now === s.result ? reworded[key] : null
                return (
                  <li key={s.id} className="sr-student" data-testid="record-student">
                    <div className="sr-student-head">
                      <span className="sr-no" aria-hidden="true">
                        {i + 1}
                      </span>
                      <input
                        className="sr-name"
                        data-testid="record-name"
                        aria-label={i + 1 + '번 학생 이름'}
                        value={s.name}
                        onChange={(e) => patchStudent(mode, s.id, { name: e.target.value })}
                        placeholder="이름 (선택)"
                      />
                      {mode === 'subject' && (
                        <Segs
                          label={i + 1 + '번 학생 성취 수준'}
                          options={LEVEL_OPTIONS}
                          value={s.level}
                          onPick={(level) => patchStudent(mode, s.id, { level })}
                          small
                        />
                      )}
                      <span className="sr-toolbar-gap" />
                      <button
                        type="button"
                        className="sf-secondary sf-sm"
                        disabled={!s.result.trim()}
                        onClick={() =>
                          void copyText(s.result.trim())
                            .then(() =>
                              say(
                                (s.name.trim() || i + 1 + '번 학생') +
                                  '의 ' +
                                  resultName +
                                  '을 복사했어요.',
                              ),
                            )
                            .catch(() =>
                              say('복사하지 못했어요. 클립보드 권한을 확인해 주세요.', true),
                            )
                        }
                      >
                        복사
                      </button>
                      <button
                        type="button"
                        className="sf-primary sf-sm"
                        data-testid="record-generate-one"
                        disabled={writing || aiWaitLeft('generate:' + mode + ':' + s.id) > 0}
                        onClick={() => generateOne(s)}
                      >
                        {writing ? (
                          <>
                            <span className="sf-spinner" aria-hidden="true" />
                            쓰는 중…
                          </>
                        ) : (
                          (s.result.trim() ? '다시 생성' : '생성') +
                          waitText('generate:' + mode + ':' + s.id)
                        )}
                      </button>
                      <button
                        type="button"
                        className="sf-icon-btn"
                        aria-label={i + 1 + '번 학생 지우기'}
                        disabled={writing}
                        onClick={() => removeStudent(s.id)}
                      >
                        ×
                      </button>
                    </div>
                    <label className="sf-field">
                      <span>{NOTES_LABEL[mode]}</span>
                      <textarea
                        rows={2}
                        data-testid="record-notes"
                        value={s.notes}
                        onChange={(e) => patchStudent(mode, s.id, { notes: e.target.value })}
                        placeholder={NOTES_HINT[mode]}
                      />
                    </label>
                    <label className="sf-field">
                      <span className="sr-result-label">
                        {resultName}
                        <span className="sr-result-meta">
                          {near && !writing && (
                            <em
                              className={
                                'sr-overlap' +
                                (near.percent >= 70
                                  ? ' is-high'
                                  : near.percent >= WARN_FLOOR
                                    ? ' is-warn'
                                    : '')
                              }
                              data-testid="record-overlap"
                              title={near.name + '의 글과 가장 비슷해요'}
                            >
                              겹침 {near.percent}%
                            </em>
                          )}
                          <em
                            className={
                              'sr-bytes' + (limit !== null && bytes > limit ? ' is-over' : '')
                            }
                            data-testid="record-bytes"
                          >
                            {bytes.toLocaleString('ko-KR')}
                            {limit !== null ? ' / ' + limit.toLocaleString('ko-KR') : ''} 바이트
                          </em>
                        </span>
                      </span>
                      <textarea
                        rows={4}
                        className={'sr-result' + (writing ? ' is-writing' : '')}
                        data-testid="record-result"
                        value={s.result}
                        readOnly={writing}
                        onChange={(e) => patchStudent(mode, s.id, { result: e.target.value })}
                        placeholder={
                          writing
                            ? 'AI가 ' + resultName + '을 쓰고 있어요…'
                            : 'AI가 쓴 ' + resultName + '이 여기에 나와요. 직접 고칠 수 있어요.'
                        }
                      />
                    </label>
                    {warn && !writing && (
                      <div
                        className={'sr-alike' + (warn.percent >= 70 ? ' is-high' : '')}
                        role="status"
                        data-testid="record-alike"
                      >
                        <span>
                          <b>{warn.percent}%</b> {warn.name}의 글과 겹쳐요
                          {warn.count > 1 ? ' (모두 ' + warn.count + '명과 비슷)' : ''}
                        </span>
                        <button
                          type="button"
                          className="sf-text-btn"
                          aria-expanded={phrasesOf === key}
                          data-testid="record-alike-phrases-toggle"
                          onClick={() => setPhrasesOf(phrasesOf === key ? null : key)}
                        >
                          {phrasesOf === key ? '접기' : '겹친 표현 보기'}
                        </button>
                        <button
                          type="button"
                          className="sf-secondary sf-sm"
                          data-testid="record-reword"
                          disabled={anyBusy || aiWaitLeft('reword:' + mode + ':' + s.id) > 0}
                          onClick={() =>
                            void reword(mode, s.id, s.name.trim() || i + 1 + '번 학생')
                          }
                        >
                          표현 바꾸기
                          {waitText('reword:' + mode + ':' + s.id)}
                        </button>
                      </div>
                    )}
                    {warn && !writing && phrasesOf === key && (
                      <ul className="sr-alike-phrases" data-testid="record-alike-phrases">
                        {sharedPhrases(s.result, alikeTexts(mode, s.id, s.result.trim())).map(
                          (phrase) => (
                            <li key={phrase}>{phrase}</li>
                          ),
                        )}
                      </ul>
                    )}
                    {undo && !writing && (
                      <p className="sr-reworded" data-testid="record-reworded">
                        <span>AI가 표현을 바꿨어요. 내용이 그대로인지 읽어 보세요.</span>
                        <button
                          type="button"
                          className="sf-text-btn"
                          data-testid="record-reword-undo"
                          onClick={() => takeBack(mode, s.id)}
                        >
                          되돌리기
                        </button>
                      </p>
                    )}
                  </li>
                )
              })}
            </ol>
            <button
              type="button"
              className="sf-ghost"
              data-testid="record-add"
              disabled={work.students.length >= MAX_STUDENTS}
              onClick={() =>
                patch(mode, (w) => ({ ...w, students: [...w.students, newStudent()] }))
              }
            >
              + 학생 추가
            </button>
          </section>
        </div>
      </>

      <input
        ref={csvRef}
        type="file"
        accept=".csv,text/csv"
        hidden
        data-testid="record-csv-file"
        onChange={(e) => {
          const file = e.target.files?.[0]
          e.target.value = ''
          if (file) void loadCsv(file)
        }}
      />

      {clearOpen && (
        <Modal title="학생 목록 비우기" onClose={() => setClearOpen(false)}>
          <div className="sr-modal-body">
            <p>
              {resultName} 탭의 학생 {work.students.filter(hasContent).length}명의 이름, 관찰 기록,
              글을 모두 지울까요? 임시 저장하지 않았다면 되돌릴 수 없어요.
            </p>
            <div className="sr-two">
              <button type="button" className="sf-secondary" onClick={() => setClearOpen(false)}>
                취소
              </button>
              <button
                type="button"
                className="sf-secondary sf-danger"
                data-testid="record-clear-confirm"
                onClick={clearStudents}
              >
                비우기
              </button>
            </div>
          </div>
        </Modal>
      )}

      {loadOpen && (
        <Modal title="내용 불러오기 (CSV)" onClose={() => setLoadOpen(false)}>
          <div className="sr-modal-body">
            <p>
              템플릿을 받아 엑셀에서 <b>이름</b>
              {mode === 'subject' ? (
                <>
                  , <b>성취 수준</b>(최상·상·보통·하·최하)
                </>
              ) : null}
              ,{' '}
              <b>
                {mode === 'subject'
                  ? '개별 관찰 및 특성 기록'
                  : mode === 'activity'
                    ? '학생 역할 및 관찰 기록'
                    : '학생 관찰 및 특성 기록'}
              </b>
              을 채운 뒤 CSV로 저장해 올려 주세요. 여기서 [CSV 저장]으로 받은 파일도 그대로 올릴 수
              있어요.
            </p>
            <p className="sr-modal-warn">올리면 지금 학생 목록이 파일 내용으로 바뀌어요.</p>
            <div className="sr-two">
              <button
                type="button"
                className="sf-secondary"
                data-testid="record-template"
                onClick={() => saveCsv(templateCsv(mode), resultName + '_템플릿.csv')}
              >
                템플릿 받기
              </button>
              <button
                type="button"
                className="sf-primary"
                data-testid="record-csv-pick"
                onClick={() => csvRef.current?.click()}
              >
                CSV 파일 올리기
              </button>
            </div>
          </div>
        </Modal>
      )}

      {listOpen && (
        <Modal title="임시 저장한 작업" onClose={() => setListOpen(false)} wide>
          <div className="sr-modal-body">
            {sessions.length === 0 ? (
              <p className="sr-empty">
                저장한 작업이 없어요. [임시 저장]을 누르면 지금 쓰던 내용을 이 기기에 남겨요.
              </p>
            ) : (
              <ul className="sr-sessions">
                {sessions.map((session) => (
                  <li key={session.id} data-testid="record-session">
                    <div className="sr-session-text">
                      <b>{session.title}</b>
                      <small>{savedAtText(session.savedAt)}</small>
                    </div>
                    <button
                      type="button"
                      className="sf-primary sf-sm"
                      onClick={() => openSession(session)}
                    >
                      불러오기
                    </button>
                    <button
                      type="button"
                      className="sf-secondary sf-sm sf-danger"
                      onClick={() => storeSessions(sessions.filter((x) => x.id !== session.id))}
                    >
                      삭제
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </Modal>
      )}

      <ToastView toast={toast} />
    </div>
  )
}
