import { spawn, spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { acquireTransferLock } from '../src/transfer-lock'

let directory: string
function runChild(crash: boolean) {
  const moduleUrl = pathToFileURL(join(__dirname, '../src/transfer-lock.ts')).href
  return spawnSync(
    process.execPath,
    [
      '--experimental-strip-types',
      '--input-type=module',
      '-e',
      `import { acquireTransferLock } from ${JSON.stringify(moduleUrl)};
       const lock = acquireTransferLock(process.argv[1]);
       if (!lock.ok) process.exit(2);
       if (process.argv[2] === 'crash') process.kill(process.pid, 'SIGKILL');
       lock.release();`,
      directory,
      crash ? 'crash' : 'normal',
    ],
    { timeout: 5000, encoding: 'utf8' },
  )
}
afterEach(() => {
  if (directory) rmSync(directory, { recursive: true, force: true })
})
describe('shared school transfer lock', () => {
  it('allows only one owner and permits a new operation after release', () => {
    directory = mkdtempSync(join(tmpdir(), 'school-transfer-'))
    const first = acquireTransferLock(directory)
    expect(first.ok).toBe(true)
    if (!first.ok) throw new Error(first.reason)
    expect(acquireTransferLock(directory).ok).toBe(false)
    first.release()
    const second = acquireTransferLock(directory)
    expect(second.ok).toBe(true)
    if (!second.ok) throw new Error(second.reason)
    first.release()
    expect(acquireTransferLock(directory).ok).toBe(false)
    second.release()
  })
  it('does not release a replacement lock owned by another operation', () => {
    directory = mkdtempSync(join(tmpdir(), 'school-transfer-'))
    const first = acquireTransferLock(directory)
    if (!first.ok) throw new Error(first.reason)
    unlinkSync(join(directory, 'active.lock'))
    const second = acquireTransferLock(directory)
    if (!second.ok) throw new Error(second.reason)
    first.release()
    expect(acquireTransferLock(directory).ok).toBe(false)
    second.release()
    const third = acquireTransferLock(directory)
    if (!third.ok) throw new Error(third.reason)
    third.release()
  })
  it('allows exactly one of two processes starting concurrently', async () => {
    directory = mkdtempSync(join(tmpdir(), 'school-transfer-'))
    const moduleUrl = pathToFileURL(join(__dirname, '../src/transfer-lock.ts')).href
    const script = `import { acquireTransferLock } from ${JSON.stringify(moduleUrl)};
      let lock;
      process.on('message', (message) => {
        if (message === 'start') {
          lock = acquireTransferLock(process.argv[1]);
          process.send(lock.ok);
        } else if (message === 'release') {
          if (lock?.ok) lock.release();
          process.disconnect();
        }
      });
      process.send('ready');`
    const children = [0, 1].map(() =>
      spawn(
        process.execPath,
        ['--experimental-strip-types', '--input-type=module', '-e', script, directory],
        { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] },
      ),
    )
    try {
      const message = (child: (typeof children)[number]) =>
        new Promise<unknown>((resolve, reject) => {
          child.once('message', resolve)
          child.once('error', reject)
        })
      expect(await Promise.all(children.map(message))).toEqual(['ready', 'ready'])
      const results = Promise.all(children.map(message))
      children.forEach((child) => child.send('start'))
      expect((await results).filter(Boolean)).toHaveLength(1)
      const exits = Promise.all(
        children.map((child) => new Promise((resolve) => child.once('exit', resolve))),
      )
      children.forEach((child) => child.send('release'))
      expect(await exits).toEqual([0, 0])
      const next = acquireTransferLock(directory)
      if (!next.ok) throw new Error(next.reason)
      next.release()
    } finally {
      children.forEach((child) => {
        if (child.exitCode === null) child.kill()
      })
    }
  }, 10000)
  it('rejects a competing process and permits it after release', () => {
    directory = mkdtempSync(join(tmpdir(), 'school-transfer-'))
    const first = acquireTransferLock(directory)
    if (!first.ok) throw new Error(first.reason)
    try {
      const competing = runChild(false)
      expect(competing.error).toBeUndefined()
      expect(competing.status).toBe(2)
    } finally {
      first.release()
    }
    expect(runChild(false).status).toBe(0)
  })
  it('does not automatically recover a lock after a process is killed', () => {
    directory = mkdtempSync(join(tmpdir(), 'school-transfer-'))
    const crashed = runChild(true)
    expect(crashed.error).toBeUndefined()
    if (process.platform !== 'win32') expect(crashed.signal).toBe('SIGKILL')
    else expect(crashed.status).not.toBe(0)
    expect(acquireTransferLock(directory).ok).toBe(false)
    expect(runChild(false).status).toBe(2)
  })
})
