import { useCallback, useEffect, useState } from 'react'
import type { ReactElement } from 'react'
import type { NeisBrowserStatus, NeisSettingsInfo, NeisVaultState } from '../../../shared/api'
import { Modal, copyText } from '../common'

const REMOTE_DEBUG_URL = 'chrome://inspect/#remote-debugging'

/**
 * 나이스 설정 모달 (쉬운 기본 화면 + 선택 기능 접이식):
 * - 기본 화면: 근무하는 교육청 고르기 1개만 노출
 * - 접이식 1: 업무포털 자동 로그인 잠금(선택)
 * - 접이식 2: 평소 쓰던 크롬 바로 연결 · 안 될 때 문의용 기록 복사
 */
export function NeisSettingsModal({
  onClose,
  say,
}: {
  onClose: () => void
  say: (text: string, bad?: boolean) => void
}): ReactElement {
  const [settings, setSettings] = useState<NeisSettingsInfo | null>(null)
  const [office, setOffice] = useState('')
  const [vault, setVault] = useState<NeisVaultState>({ saved: false, open: false })
  const [browser, setBrowser] = useState<NeisBrowserStatus | null>(null)
  const [diagnostic, setDiagnostic] = useState<string | null>(null)

  const [loginId, setLoginId] = useState('')
  const [loginPassword, setLoginPassword] = useState('')
  const [savePin, setSavePin] = useState('')
  const [unlockPin, setUnlockPin] = useState('')

  const [busy, setBusy] = useState(false)
  const [statusMsg, setStatusMsg] = useState<{ text: string; bad?: boolean } | null>(null)

  const refreshAll = useCallback(async () => {
    try {
      const [s, v, b, d] = await Promise.all([
        window.saenggibu.neisSettingsGet(),
        window.saenggibu.neisVaultState(),
        window.saenggibu.neisBrowserStatus(),
        window.saenggibu.neisLastDiagnostic(),
      ])
      setSettings(s)
      setOffice(s.office ?? '')
      setVault(v)
      setBrowser(b)
      setDiagnostic(d)
    } catch {
      setStatusMsg({ text: '설정을 불러오지 못했어요.', bad: true })
    }
  }, [])

  useEffect(() => {
    void refreshAll()
  }, [refreshAll])

  const saveOffice = async () => {
    setBusy(true)
    setStatusMsg(null)
    try {
      const res = await window.saenggibu.neisSettingsSet({ office })
      if (res.ok) {
        setStatusMsg({ text: '교육청을 저장했어요.' })
        say('교육청을 저장했어요.')
        await refreshAll()
      } else {
        setStatusMsg({ text: res.reason, bad: true })
      }
    } finally {
      setBusy(false)
    }
  }

  const handleSaveVault = async () => {
    setBusy(true)
    setStatusMsg(null)
    try {
      const res = await window.saenggibu.neisVaultSave({
        id: loginId,
        password: loginPassword,
        pin: savePin,
      })
      if (res.ok) {
        setLoginId('')
        setLoginPassword('')
        setSavePin('')
        setStatusMsg({ text: res.message })
        say(res.message)
        await refreshAll()
      } else {
        setStatusMsg({ text: res.reason, bad: true })
      }
    } finally {
      setBusy(false)
    }
  }

  const handleOpenVault = async () => {
    setBusy(true)
    setStatusMsg(null)
    try {
      const res = await window.saenggibu.neisVaultOpen(unlockPin)
      setUnlockPin('')
      if (res.ok) {
        setStatusMsg({ text: res.message })
        say(res.message)
      } else {
        setStatusMsg({ text: res.reason, bad: true })
      }
      await refreshAll()
    } finally {
      setBusy(false)
    }
  }

  const handleLockVault = async () => {
    setBusy(true)
    setStatusMsg(null)
    try {
      const res = await window.saenggibu.neisVaultLock()
      if (res.ok) setStatusMsg({ text: res.message })
      await refreshAll()
    } finally {
      setBusy(false)
    }
  }

  const handleClearVault = async () => {
    setBusy(true)
    setStatusMsg(null)
    try {
      const res = await window.saenggibu.neisVaultClear()
      setLoginId('')
      setLoginPassword('')
      setSavePin('')
      setUnlockPin('')
      if (res.ok) {
        setStatusMsg({ text: res.message })
        say(res.message)
      }
      await refreshAll()
    } finally {
      setBusy(false)
    }
  }

  const refreshBrowser = async () => {
    setBusy(true)
    try {
      const b = await window.saenggibu.neisBrowserStatus()
      setBrowser(b)
      say(
        b.teacherConnected
          ? `평소 쓰시는 ${b.teacherBrowser === 'edge' ? 'Edge' : 'Chrome'}에 연결돼 있어요.`
          : '평소 크롬 연결이 꺼져 있어요. [나이스로 보내기]를 누르면 새 크롬 창이 자동으로 열립니다.',
      )
    } finally {
      setBusy(false)
    }
  }

  const copyDebugAddress = async () => {
    try {
      await copyText(REMOTE_DEBUG_URL)
      say('크롬 주소창에 붙여넣을 주소를 복사했어요.')
    } catch {
      say('주소를 복사하지 못했어요. 직접 입력해 주세요.', true)
    }
  }

  const copyDiagnostic = async () => {
    if (!diagnostic) return
    try {
      await copyText(diagnostic)
      say('문의용 기록을 복사했어요. 학생 이름과 글은 들어 있지 않아요.')
    } catch {
      say('기록을 복사하지 못했어요.', true)
    }
  }

  const lastOfficeName = settings?.lastOffice
    ? settings.offices.find((o) => o.code === settings.lastOffice)?.name
    : undefined

  return (
    <Modal title="나이스 설정" onClose={onClose} wide>
      <div className="sr-modal-body sr-neis-settings">
        {statusMsg && (
          <p
            className={statusMsg.bad ? 'sr-neis-banner is-bad' : 'sr-neis-banner is-ok'}
            role="status"
            data-testid="neis-settings-status"
          >
            {statusMsg.text}
          </p>
        )}

        <section className="sr-neis-sec">
          <h3>근무하는 교육청</h3>
          <p className="sr-neis-note">
            교육청을 한 번만 골라 두시면, <b>[나이스로 보내기]</b>를 눌렀을 때 바로 업무포털이
            열려요. 고르지 않아도 보낼 때 선택할 수 있습니다.
          </p>
          <div className="sr-neis-office-row">
            <select
              aria-label="근무하는 교육청"
              data-testid="neis-office-select"
              value={office}
              disabled={busy}
              onChange={(e) => setOffice(e.target.value)}
            >
              <option value="">
                {lastOfficeName ? `자동 (최근: ${lastOfficeName}교육청)` : '보낼 때 고르기'}
              </option>
              {(settings?.offices ?? []).map((o) => (
                <option key={o.code} value={o.code}>
                  {o.name}교육청
                </option>
              ))}
            </select>
            <button
              type="button"
              className="sf-primary sf-sm"
              data-testid="neis-settings-save"
              disabled={busy}
              onClick={() => void saveOffice()}
            >
              저장
            </button>
          </div>
          {browser && !browser.installedBrowser && (
            <p className="sf-error sr-neis-error">
              이 컴퓨터에서 Chrome 또는 Edge를 찾지 못했어요. 먼저 설치해 주세요.
            </p>
          )}
        </section>

        <details className="sr-neis-more" open={vault.saved && !vault.open}>
          <summary>
            업무포털 비밀번호 자동 입력 (선택)
            {vault.saved && (
              <span className="sr-neis-chip">{vault.open ? '잠금 풀림' : '잠겨 있음'}</span>
            )}
          </summary>
          <div className="sr-neis-more-body">
            <p className="sr-neis-note">
              매번 비밀번호를 치기 번거로우실 때만 쓰세요. 나만의 6자리 번호로 잠가 이 컴퓨터에만
              저장하며, 앱을 닫으면 자동으로 잠깁니다. 공동·금융인증서는 나이스 화면에서 직접 인증해
              주세요.
            </p>

            {!vault.saved ? (
              <div className="sr-neis-vault-form">
                <div className="sr-neis-row">
                  <label className="sf-field">
                    <span>업무포털 아이디 (선택)</span>
                    <input
                      data-testid="neis-vault-id"
                      value={loginId}
                      disabled={busy}
                      autoComplete="off"
                      onChange={(e) => setLoginId(e.target.value)}
                      placeholder="비워 두면 비밀번호만 채워요"
                    />
                  </label>
                  <label className="sf-field">
                    <span>업무포털 비밀번호</span>
                    <input
                      type="password"
                      data-testid="neis-vault-password"
                      value={loginPassword}
                      disabled={busy}
                      autoComplete="off"
                      onChange={(e) => setLoginPassword(e.target.value)}
                      placeholder="업무포털 비밀번호"
                    />
                  </label>
                </div>
                <label className="sf-field">
                  <span>나만의 잠금 번호 (6자 이상, 같은 숫자·연속 숫자 불가)</span>
                  <input
                    type="password"
                    data-testid="neis-vault-pin"
                    value={savePin}
                    disabled={busy}
                    autoComplete="off"
                    onChange={(e) => setSavePin(e.target.value)}
                    placeholder="예: 246813"
                  />
                </label>
                <div className="sf-btn-row">
                  <button
                    type="button"
                    className="sf-primary sf-sm"
                    data-testid="neis-vault-save"
                    disabled={busy}
                    onClick={() => void handleSaveVault()}
                  >
                    잠가서 저장
                  </button>
                </div>
              </div>
            ) : vault.open ? (
              <div className="sr-neis-vault-state">
                <p className="sr-neis-banner is-ok" data-testid="neis-vault-open-badge">
                  잠금이 풀려 있어요. 앱을 닫을 때까지 업무포털 로그인을 자동으로 채워 드려요.
                </p>
                <div className="sf-btn-row">
                  <button
                    type="button"
                    className="sf-secondary sf-sm"
                    data-testid="neis-vault-lock"
                    disabled={busy}
                    onClick={() => void handleLockVault()}
                  >
                    지금 잠그기
                  </button>
                  <button
                    type="button"
                    className="sf-secondary sf-sm sf-danger"
                    data-testid="neis-vault-clear"
                    disabled={busy}
                    onClick={() => void handleClearVault()}
                  >
                    저장 정보 지우기
                  </button>
                </div>
              </div>
            ) : (
              <div className="sr-neis-vault-form">
                <p className="sr-neis-note">
                  저장해 둔 로그인 정보가 잠겨 있어요. 5번 틀리면 보안을 위해 자동으로 지워집니다.
                </p>
                <label className="sf-field">
                  <span>잠금 번호 입력</span>
                  <input
                    type="password"
                    data-testid="neis-vault-unlock-pin"
                    value={unlockPin}
                    disabled={busy}
                    autoComplete="off"
                    onChange={(e) => setUnlockPin(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !busy) void handleOpenVault()
                    }}
                    placeholder="저장할 때 정한 6자리 번호"
                  />
                </label>
                <div className="sf-btn-row">
                  <button
                    type="button"
                    className="sf-primary sf-sm"
                    data-testid="neis-vault-unlock"
                    disabled={busy}
                    onClick={() => void handleOpenVault()}
                  >
                    잠금 풀기
                  </button>
                  <button
                    type="button"
                    className="sf-secondary sf-sm sf-danger"
                    data-testid="neis-vault-clear"
                    disabled={busy}
                    onClick={() => void handleClearVault()}
                  >
                    저장 정보 지우기
                  </button>
                </div>
              </div>
            )}
          </div>
        </details>

        <details className="sr-neis-more">
          <summary>
            더 편하게 쓰기 · 안 될 때 (선택)
            {browser?.teacherConnected && <span className="sr-neis-chip is-ok">크롬 연결됨</span>}
          </summary>
          <div className="sr-neis-more-body">
            {browser?.teacherConnected ? (
              <p className="sr-neis-banner is-ok" data-testid="neis-browser-connected">
                평소 쓰시는 {browser.teacherBrowser === 'edge' ? 'Microsoft Edge' : 'Google Chrome'}
                에 바로 연결돼 있어요. 이미 열어 둔 나이스 화면을 그대로 씁니다.
              </p>
            ) : (
              <>
                <p className="sr-neis-note">
                  그냥 <b>[나이스로 보내기]</b>만 누르면 새 크롬 창이 자동으로 열립니다. 이미
                  로그인해 둔 평소 크롬을 그대로 쓰고 싶을 때만, 크롬 주소창에 아래 주소를 붙여넣고
                  허용을 한 번만 눌러 주세요.
                </p>
                <div className="sr-neis-code-row">
                  <code>{REMOTE_DEBUG_URL}</code>
                  <button
                    type="button"
                    className="sf-secondary sf-sm"
                    onClick={() => void copyDebugAddress()}
                  >
                    주소 복사
                  </button>
                </div>
              </>
            )}
            <div className="sf-btn-row">
              <button
                type="button"
                className="sf-secondary sf-sm"
                disabled={busy}
                onClick={() => void refreshBrowser()}
              >
                연결 다시 확인
              </button>
              {diagnostic && (
                <button
                  type="button"
                  className="sf-secondary sf-sm"
                  data-testid="neis-copy-diagnostic"
                  onClick={() => void copyDiagnostic()}
                >
                  안 될 때 문의용 기록 복사
                </button>
              )}
            </div>
            {diagnostic && (
              <p className="sr-neis-note">
                문의용 기록에는 학생 이름과 글이 전혀 들어가지 않고, 어느 메뉴에서 멈췄는지만
                복사됩니다.
              </p>
            )}
          </div>
        </details>
      </div>
    </Modal>
  )
}
