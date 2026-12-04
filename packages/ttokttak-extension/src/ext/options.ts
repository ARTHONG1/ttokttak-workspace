/**
 * The settings page: the 교육청 (where [나이스로 보내기] opens the 업무포털), the 다운로드 사유
 * NEIS asks for with the roster, and the PIN-locked 업무포털 sign-in (journey.ts, core/vault.ts).
 */
import type { PopupReply } from './messages'
import { h } from './page-ui'

const send = <T>(type: string, payload?: unknown): Promise<T | null> =>
  new Promise((resolve) =>
    chrome.runtime.sendMessage({ type, payload }, (r: unknown) => resolve((r ?? null) as T | null)),
  )

const el = <T extends HTMLElement = HTMLElement>(id: string): T => document.getElementById(id) as T

function say(id: string, reply: PopupReply | null): void {
  const box = el(id)
  box.textContent = !reply
    ? '확장 프로그램이 응답하지 않아요.'
    : reply.ok
      ? reply.message
      : reply.reason
  box.className = 'status ' + (reply?.ok ? 'ok' : 'bad')
}

async function drawVault(): Promise<void> {
  const state = await send<{ saved: boolean; open: boolean }>('vault:state')
  el('vaultState').textContent = !state?.saved
    ? '저장한 로그인 정보가 없어요.'
    : state.open
      ? '저장되어 있고, 지금은 잠금이 풀려 있어요(크롬을 닫으면 잠겨요).'
      : '저장되어 있고, 잠겨 있어요. 확장 아이콘에서 PIN을 넣으면 풀려요.'
  el('vaultLock').hidden = !state?.open
  el('vaultClear').hidden = !state?.saved
}

async function init(): Promise<void> {
  const settings = await send<{
    office?: string
    reason: string
    offices: { code: string; name: string }[]
  }>('settings:get')
  const office = el<HTMLSelectElement>('office')
  office.replaceChildren(
    h('option', { value: '' }, '교육청 고르기'),
    ...(settings?.offices ?? []).map((o) => h('option', { value: o.code }, o.name)),
  )
  office.value = settings?.office ?? ''
  el<HTMLInputElement>('reason').value = settings?.reason ?? ''
  el('saveSettings').addEventListener('click', async () => {
    say(
      'settingsStatus',
      await send<PopupReply>('settings:set', {
        office: office.value || undefined,
        reason: el<HTMLInputElement>('reason').value,
      }),
    )
  })
  el('vaultSave').addEventListener('click', async () => {
    const pin = el<HTMLInputElement>('pin').value
    if (pin !== el<HTMLInputElement>('pin2').value)
      return say('vaultStatus', { ok: false, reason: 'PIN 두 칸이 서로 달라요.' })
    const reply = await send<PopupReply>('vault:save', {
      id: el<HTMLInputElement>('signInId').value,
      password: el<HTMLInputElement>('password').value,
      pin,
    })
    say('vaultStatus', reply)
    if (reply?.ok) for (const id of ['password', 'pin', 'pin2']) el<HTMLInputElement>(id).value = ''
    await drawVault()
  })
  el('vaultLock').addEventListener('click', async () => {
    say('vaultStatus', await send<PopupReply>('vault:lock'))
    await drawVault()
  })
  el('vaultClear').addEventListener('click', async () => {
    if (!window.confirm('저장한 로그인 정보를 지울까요?')) return
    say('vaultStatus', await send<PopupReply>('vault:clear'))
    await drawVault()
  })
  await drawVault()
}

void init()
