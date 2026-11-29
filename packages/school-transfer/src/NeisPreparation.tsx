import { useEffect, useRef, useState, type ReactElement } from 'react'
import {
  buildMappedNeisV2,
  parseNeisRoster,
  type NeisIdentity,
  type NeisMappingInput,
  type NeisV2,
} from './neis-v2'

interface Props {
  mode: 'subject' | 'behavior' | 'activity'
  schoolLevel: NeisIdentity['schoolLevel'] | ''
  grade: string
  item: string
  source: NeisMappingInput['source']
  verification?: {
    start: (text: string, requestId: string) => Promise<{ message: string }>
    subscribe: (
      listener: (event: { requestId: string; stage: string; hint?: string }) => void,
    ) => () => void
    cancel: (requestId: string) => Promise<unknown>
  }
}

const activityNames: Record<string, string> = {
  autonomy: '자율·자치활동',
  club: '동아리활동',
  career: '진로활동',
  'autonomy-club': '자율·자치활동 및 동아리활동',
}

export function NeisPreparation({
  mode,
  schoolLevel,
  grade,
  item,
  source,
  verification,
}: Props): ReactElement {
  const [school, setSchool] = useState('')
  const [year, setYear] = useState('')
  const [level, setLevel] = useState(schoolLevel)
  const [gradeInput, setGrade] = useState(grade.trim().replace(/학년$/, '').trim())
  const [classNo, setClassNo] = useState('')
  const [term, setTerm] = useState('')
  const [rosterInput, setRoster] = useState('')
  const [numbers, setNumbers] = useState<Record<string, string>>({})
  const [confirmed, setConfirmed] = useState(false)
  const [result, setResult] = useState<ReturnType<typeof buildMappedNeisV2> | null>(null)
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState('')
  const [verificationMessage, setVerificationMessage] = useState('')
  const [cancelling, setCancelling] = useState(false)
  const active = useRef<{ cancel: () => void; unsubscribe: () => void } | null>(null)
  useEffect(
    () => () => {
      const request = active.current
      active.current = null
      request?.unsubscribe()
      request?.cancel()
    },
    [],
  )
  const verify = async (pkg: NeisV2) => {
    if (!verification || active.current) return
    const requestId = crypto.randomUUID()
    const stages: Record<string, string> = {
      'browser-opening': '브라우저를 여는 중',
      'waiting-login': '나이스 로그인 대기 중',
      'finding-screen': '기록 입력 화면을 찾는 중',
      'waiting-selection': '입력 화면 선택 대기 중',
      verifying: '입력 화면을 확인하는 중',
      writing: '나이스에 입력하는 중',
      done: '나이스 입력 완료',
      failed: '나이스 전송 종료',
      cancelled: '나이스 전송 취소',
    }
    const request = {
      cancel: () => {
        void verification.cancel(requestId).catch(() => undefined)
      },
      unsubscribe: () => {},
    }
    active.current = request
    setBusy(true)
    setCancelling(false)
    setProgress(stages['browser-opening'])
    setVerificationMessage('')
    try {
      request.unsubscribe = verification.subscribe((event) => {
        if (active.current !== request || event.requestId !== requestId) return
        setProgress(event.hint || stages[event.stage] || '나이스로 보내는 중')
      })
      const response = await verification.start(JSON.stringify(pkg), requestId)
      if (active.current === request) setVerificationMessage(response.message)
    } catch {
      if (active.current === request)
        setVerificationMessage(
          '나이스 전송을 멈췄어요. 일부 학생이 입력됐을 수 있으니 나이스 화면에서 입력 결과를 확인해 주세요.',
        )
    } finally {
      if (active.current === request) {
        active.current = null
        request.unsubscribe()
        setBusy(false)
        setCancelling(false)
      }
    }
  }
  const record = mode === 'subject' && level === 'elementary' ? 'elementary-subject' : mode
  const recordName =
    record === 'elementary-subject'
      ? '평어'
      : record === 'subject'
        ? '교과 세특'
        : record === 'behavior'
          ? '행발'
          : '창체'
  const integer = (value: string) => (/^[1-9]\d*$/.test(value) ? Number(value) : NaN)
  const check = () => {
    const roster = parseNeisRoster(rosterInput)
    if (!roster || !level || (term !== '1' && term !== '2')) {
      setResult({ ok: false, reason: '학교급, 학기 및 전체 학급 명단의 형식을 확인해 주세요.' })
      return
    }
    setResult(
      buildMappedNeisV2({
        requestId: crypto.randomUUID(),
        identity: {
          school,
          year: integer(year),
          grade: integer(gradeInput),
          classNo: integer(classNo),
          schoolLevel: level,
          term: term === '1' ? 1 : 2,
          record,
          item: mode === 'behavior' ? '' : item,
        },
        source,
        roster,
        mapping: source.map(({ id }) => ({ id, number: integer(numbers[id] ?? '') })),
        confirmed,
      }),
    )
  }
  return (
    <form
      className="sr-modal-body"
      onSubmit={(event) => {
        event.preventDefault()
        if (!active.current) check()
      }}
      onChange={(event) => {
        setResult(null)
        setVerificationMessage('')
        if (!(event.target instanceof HTMLInputElement && event.target.type === 'checkbox'))
          setConfirmed(false)
      }}
    >
      <p>
        <b>{recordName} 전송 자료 확인</b>
        {item && ` · ${mode === 'activity' ? (activityNames[item] ?? item) : item}`}
      </p>
      <p>
        전체 학급 명단과 학생별 글을 대조해 주세요. 나이스에 연결하면 선택한 학생의 글을 입력합니다.
        학교 환경에서의 실제 입력은 아직 검증 전입니다.
      </p>
      <fieldset disabled={busy} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
        <div className="sr-two">
          <label className="sf-field">
            <span>학교명</span>
            <input value={school} onChange={(e) => setSchool(e.target.value)} required />
          </label>
          <label className="sf-field">
            <span>학년도</span>
            <input
              inputMode="numeric"
              value={year}
              onChange={(e) => setYear(e.target.value)}
              required
            />
          </label>
          <label className="sf-field">
            <span>학교급</span>
            <select
              value={level}
              disabled={Boolean(schoolLevel)}
              onChange={(e) => setLevel(e.target.value as Props['schoolLevel'])}
              required
            >
              <option value="">선택</option>
              <option value="elementary">초등학교</option>
              <option value="middle">중학교</option>
              <option value="high">고등학교</option>
            </select>
          </label>
          <label className="sf-field">
            <span>학년</span>
            <input
              inputMode="numeric"
              value={gradeInput}
              readOnly={Boolean(grade.trim())}
              onChange={(e) => setGrade(e.target.value)}
              required
            />
          </label>
          <label className="sf-field">
            <span>반</span>
            <input
              inputMode="numeric"
              value={classNo}
              onChange={(e) => setClassNo(e.target.value)}
              required
            />
          </label>
          <label className="sf-field">
            <span>학기</span>
            <select value={term} onChange={(e) => setTerm(e.target.value)} required>
              <option value="">선택</option>
              <option value="1">1학기</option>
              <option value="2">2학기</option>
            </select>
          </label>
        </div>
        <label className="sf-field">
          <span>독립적으로 확인한 나이스 전체 학급 명단 (번호와 이름을 탭으로 구분)</span>
          <textarea
            rows={4}
            value={rosterInput}
            onChange={(e) => setRoster(e.target.value)}
            placeholder={'1\t학생 이름\n2\t학생 이름'}
            required
          />
        </label>
        <p>작성 목록의 학생마다 실제 번호를 지정하세요. 글이 비어 있는 학생도 포함해야 합니다.</p>
        <div style={{ maxHeight: 240, overflowY: 'auto' }}>
          {source.map((student, index) => (
            <label className="sf-field" key={index}>
              <span>
                {index + 1}. {student.name || '(이름 없음)'} · {student.text || '(빈 글)'}
              </span>
              <input
                aria-label={`${index + 1}번째 학생 번호`}
                inputMode="numeric"
                value={numbers[student.id] ?? ''}
                onChange={(e) => setNumbers((old) => ({ ...old, [student.id]: e.target.value }))}
                required
              />
            </label>
          ))}
        </div>
        <label>
          <input
            type="checkbox"
            checked={confirmed}
            onChange={(e) => setConfirmed(e.target.checked)}
          />{' '}
          실제 학급과 기록 항목, 학생별 대응을 모두 확인했습니다.
        </label>
        <div className="sf-btn-row">
          <button type="submit" className="sf-primary sf-sm" disabled={!confirmed}>
            전송 준비 확인
          </button>
        </div>
      </fieldset>
      {result && (
        <div role="status" className={result.ok ? 'sf-send-note' : 'sf-send-note sf-send-warn'}>
          {result.ok ? (
            <>
              <p>
                전송 자료 확인 완료 · {result.pkg.students.length}명 (빈 글{' '}
                {result.pkg.students.filter((s) => !s.text.trim()).length}명)
              </p>
              <p>{result.pkg.students.map((s) => `${s.number}번 ${s.name}`).join(' · ')}</p>
              <p>전송 전에 나이스에서 학교·학급·기록 항목과 첫 입력 칸을 확인해 주세요.</p>
              {verification && (
                <button
                  type="button"
                  className="sf-primary sf-sm"
                  disabled={busy}
                  onClick={() => void verify(result.pkg)}
                >
                  나이스로 보내기
                </button>
              )}
            </>
          ) : (
            <p>{result.reason}</p>
          )}
        </div>
      )}
      {busy && (
        <div role="status" className="sf-send-note">
          <p>{cancelling ? '전송 취소 중' : progress}</p>
          <button
            type="button"
            className="sf-secondary sf-sm"
            disabled={cancelling}
            onClick={() => {
              setCancelling(true)
              active.current?.cancel()
            }}
          >
            취소
          </button>
        </div>
      )}
      {verificationMessage && (
        <p role="status" className="sf-send-note sf-send-warn">
          {verificationMessage}
        </p>
      )}
    </form>
  )
}
