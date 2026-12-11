/**
 * 똑딱파일명: saving the renamed copies. The originals are never touched; the bytes are copied
 * in the browser, one file at a time, into a new folder or a ZIP. Nothing goes to a server.
 */
import JSZip from 'jszip'
import { mappingCsv } from './rename-core'

/** a ZIP is built in memory, so it stays well under what a browser tab holds */
export const ZIP_LIMIT_BYTES = 500 * 1024 * 1024

export interface SaveItem {
  file: File
  name: string
}

interface DirHandle {
  getDirectoryHandle(name: string, options?: { create?: boolean }): Promise<DirHandle>
  getFileHandle(
    name: string,
    options?: { create?: boolean },
  ): Promise<{ createWritable(): Promise<WritableStream<Uint8Array>> }>
}

type PickerWindow = Window & {
  showDirectoryPicker?: (options?: { mode?: 'readwrite' }) => Promise<DirHandle>
}

/** Chrome and Edge on a computer can write into a folder the person picks */
export function canSaveToFolder(): boolean {
  return typeof (window as PickerWindow).showDirectoryPicker === 'function'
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

/**
 * A new folder inside the folder the person picks, so nothing there is overwritten.
 * Returns the new folder's name, or null when the person closed the picker.
 */
export async function saveToFolder(
  items: SaveItem[],
  rows: Array<{ from: string; to: string }>,
  onProgress: (done: number) => void,
  signal: AbortSignal,
): Promise<string | null> {
  const picker = (window as PickerWindow).showDirectoryPicker
  if (!picker) throw new Error('이 브라우저는 폴더에 바로 저장할 수 없어요.')
  let parent: DirHandle
  try {
    parent = await picker.call(window, { mode: 'readwrite' })
  } catch {
    return null
  }
  const folderName = resultName()
  const dir = await parent.getDirectoryHandle(folderName, { create: true })
  let done = 0
  for (const item of items) {
    if (signal.aborted) throw new DOMException('stopped', 'AbortError')
    const handle = await dir.getFileHandle(item.name, { create: true })
    const writable = await handle.createWritable()
    await item.file.stream().pipeTo(writable)
    onProgress(++done)
  }
  const list = await dir.getFileHandle('이름바꾸기_목록.csv', { create: true })
  const writable = await list.createWritable()
  await new Blob([mappingCsv(rows)], { type: 'text/csv' }).stream().pipeTo(writable)
  return folderName
}

export function totalBytes(items: SaveItem[]): number {
  return items.reduce((sum, item) => sum + item.file.size, 0)
}

/** one ZIP without compression (documents and pictures hardly shrink, and it is quicker) */
export async function buildZip(
  items: SaveItem[],
  rows: Array<{ from: string; to: string }>,
  onProgress: (percent: number) => void,
): Promise<Blob> {
  const zip = new JSZip()
  const folder = zip.folder(resultName())!
  for (const item of items) folder.file(item.name, item.file, { binary: true })
  folder.file('이름바꾸기_목록.csv', mappingCsv(rows))
  return zip.generateAsync({ type: 'blob', compression: 'STORE' }, (meta) =>
    onProgress(Math.round(meta.percent)),
  )
}
