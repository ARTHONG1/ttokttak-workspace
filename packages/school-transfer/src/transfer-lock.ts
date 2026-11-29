import { randomUUID } from 'node:crypto'
import { closeSync, mkdirSync, openSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

export const sharedTransferLockDir = join(homedir(), '.ttokttak', 'school-transfer')

type TransferLock = { ok: true; release: () => void } | { ok: false; reason: string }

// Exclusive creation is atomic across the two desktop processes. A lock left
// after a crash must be inspected by the teacher before it can be removed.
export function acquireTransferLock(directory: string): TransferLock {
  const path = join(directory, 'active.lock')
  const owner = JSON.stringify({ pid: process.pid, id: randomUUID() })
  try {
    mkdirSync(directory, { recursive: true, mode: 0o700 })
    const fd = openSync(path, 'wx', 0o600)
    try {
      writeFileSync(fd, owner, 'utf8')
    } finally {
      closeSync(fd)
    }
  } catch {
    return {
      ok: false,
      reason:
        '다른 전송이 진행 중이거나 이전 전송이 비정상 종료되었어요. 두 앱의 전송 상태와 실제 입력 내용을 확인해 주세요. 잠금 확인이 필요하면 관리자에게 문의해 주세요.',
    }
  }
  let released = false
  return {
    ok: true,
    release() {
      if (released) return
      released = true
      try {
        if (readFileSync(path, 'utf8') === owner) unlinkSync(path)
      } catch {
        // Fail closed: an unreadable lock cannot safely be reclaimed.
      }
    },
  }
}
