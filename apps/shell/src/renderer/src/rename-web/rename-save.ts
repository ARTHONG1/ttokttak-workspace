/**
 * 똑딱파일명: saving the renamed copies. The originals are never touched; the bytes are copied
 * in the browser into one ZIP the person downloads. Nothing goes to a server. (Writing straight
 * into a folder was taken out: the browser's "let this site edit files?" question put people off.)
 */
import JSZip from 'jszip'
import { nameKey, safeName, splitName } from './rename-core'

/** a ZIP is built in memory, so it stays well under what a browser tab holds */
export const ZIP_LIMIT_BYTES = 500 * 1024 * 1024

interface Source {
  id: string
  file: File
}
export interface SaveItem extends Source {
  name: string
}

/**
 * Resolve by source ID, never by position in a filtered or sorted list. A row still waiting for
 * review is allowed: `finalNames` already gives it the original name, and this checks it the same.
 */
export function checkedItems(
  rows: Source[],
  finals: ReadonlyMap<string, { name: string; review: boolean }>,
): SaveItem[] {
  if (!rows.length || rows.length !== finals.size) throw new Error('Count mismatch')
  const ids = new Set<string>()
  const names = new Set<string>()
  return rows.map(({ id, file }) => {
    const final = finals.get(id)
    if (
      !id ||
      ids.has(id) ||
      !final ||
      !safeName(final.name) ||
      names.has(nameKey(final.name)) ||
      splitName(final.name).ext !== splitName(file.name).ext
    )
      throw new Error('Invalid rename')
    ids.add(id)
    names.add(nameKey(final.name))
    return { id, file, name: final.name }
  })
}

function stamp(): string {
  const d = new Date()
  const two = (n: number) => String(n).padStart(2, '0')
  return (
    d.getFullYear() +
    two(d.getMonth() + 1) +
    two(d.getDate()) +
    '_' +
    two(d.getHours()) +
    two(d.getMinutes())
  )
}

export function resultName(): string {
  return '똑딱파일명_' + stamp()
}

export function totalBytes(items: SaveItem[]): number {
  return items.reduce((sum, item) => sum + item.file.size, 0)
}

function bytesEqual(source: Uint8Array, target: Uint8Array, offset: number): boolean {
  const len = source.length
  if (offset + len > target.length) return false
  let i = 0
  if (source.byteOffset % 4 === 0 && (target.byteOffset + offset) % 4 === 0) {
    const words = len >>> 2
    if (words > 0) {
      const a = new Uint32Array(source.buffer, source.byteOffset, words)
      const b = new Uint32Array(target.buffer, target.byteOffset + offset, words)
      for (let w = 0; w < words; w++) {
        if (a[w] !== b[w]) return false
      }
      i = words << 2
    }
  }
  for (; i < len; i++) {
    if (source[i] !== target[offset + i]) return false
  }
  return true
}

const yieldMainThread = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

/** Reopen the generated archive before download. Compare one entry at a time. */
export async function verifyZip(
  bytes: ArrayBuffer,
  items: SaveItem[],
  onProgress?: (percent: number) => void,
): Promise<void> {
  const zip = await JSZip.loadAsync(bytes)
  const remaining = new Set(Object.keys(zip.files))
  if (remaining.size !== items.length) throw new Error('ZIP count mismatch')
  const totalSize = items.reduce((sum, item) => sum + item.file.size, 0)
  let checkedBytes = 0
  let sinceYield = 0
  for (let idx = 0; idx < items.length; idx++) {
    const { name, file } = items[idx]
    if (!remaining.delete(name) || zip.files[name].dir) throw new Error('ZIP name mismatch')
    const data = await zip.files[name].async('uint8array')
    if (data.length !== file.size) throw new Error('ZIP size mismatch')
    const chunk = 1024 * 1024
    for (let start = 0; start < file.size; start += chunk) {
      const source = new Uint8Array(await file.slice(start, start + chunk).arrayBuffer())
      if (source.length !== Math.min(chunk, file.size - start) || !bytesEqual(source, data, start))
        throw new Error('ZIP content mismatch')
      checkedBytes += source.length
      sinceYield += source.length
      if (sinceYield >= 8 * 1024 * 1024) {
        sinceYield = 0
        if (onProgress && totalSize > 0) onProgress(90 + Math.floor((checkedBytes / totalSize) * 9))
        await yieldMainThread()
      }
    }
    if (onProgress && totalSize === 0) onProgress(90 + Math.floor(((idx + 1) / items.length) * 9))
  }
}

export async function buildZip(
  items: SaveItem[],
  onProgress: (percent: number) => void,
): Promise<Blob> {
  if (totalBytes(items) > ZIP_LIMIT_BYTES) throw new Error('ZIP size limit')
  const zip = new JSZip()
  for (const { name, file } of items)
    zip.file(name, await file.arrayBuffer(), { binary: true, createFolders: false })
  const bytes = await zip.generateAsync({ type: 'arraybuffer', compression: 'STORE' }, (meta) =>
    onProgress(Math.round(meta.percent * 0.9)),
  )
  await verifyZip(bytes, items, onProgress)
  onProgress(100)
  return new Blob([bytes], { type: 'application/zip' })
}
