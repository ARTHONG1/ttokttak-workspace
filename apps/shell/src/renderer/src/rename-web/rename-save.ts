/**
 * 똑딱파일명: saving the renamed copies. The originals are never touched; the bytes are copied
 * in the browser into one ZIP the person downloads. Nothing goes to a server. (Writing straight
 * into a folder was taken out: the browser's "let this site edit files?" question put people off.)
 */
import JSZip from 'jszip'
import { mappingCsv } from './rename-core'

/** a ZIP is built in memory, so it stays well under what a browser tab holds */
export const ZIP_LIMIT_BYTES = 500 * 1024 * 1024

export interface SaveItem {
  file: File
  name: string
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
