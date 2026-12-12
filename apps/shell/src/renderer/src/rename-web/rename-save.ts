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

/** Resolve by source ID, never by position in a filtered or sorted list. */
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
      final.review ||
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

/** Reopen the generated archive before download. Compare one entry at a time. */
export async function verifyZip(bytes: ArrayBuffer, items: SaveItem[]): Promise<void> {
  const zip = await JSZip.loadAsync(bytes)
  const remaining = new Set(Object.keys(zip.files))
  if (remaining.size !== items.length) throw new Error('ZIP count mismatch')
  for (const { name, file } of items) {
    if (!remaining.delete(name) || zip.files[name].dir) throw new Error('ZIP name mismatch')
    const data = await zip.files[name].async('uint8array')
    if (data.length !== file.size) throw new Error('ZIP size mismatch')
    const chunk = 1024 * 1024
    for (let start = 0; start < file.size; start += chunk) {
      const source = new Uint8Array(await file.slice(start, start + chunk).arrayBuffer())
      if (
        source.length !== Math.min(chunk, file.size - start) ||
        source.some((byte, index) => byte !== data[start + index])
      )
        throw new Error('ZIP content mismatch')
    }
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
  await verifyZip(bytes, items)
  onProgress(100)
  return new Blob([bytes], { type: 'application/zip' })
}
