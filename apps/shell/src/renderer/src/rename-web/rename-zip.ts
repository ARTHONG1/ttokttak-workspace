/**
 * 똑딱파일명: taking files out of a ZIP or a dropped folder, all in the browser.
 * A ZIP passes the shared bomb gate (@genoffice/zip-gate) before JSZip reads it; nested ZIPs
 * are kept as files, not opened. Nothing leaves the computer.
 */
import JSZip from 'jszip'
import { assertZipInflatesWithinLimits, DEFAULT_ZIP_LIMITS } from '@genoffice/zip-gate'
import { isJunkFile } from './rename-core'

/** a ZIP bigger than this is not opened in a browser tab */
export const ZIP_OPEN_LIMIT_BYTES = 500 * 1024 * 1024

export function isZipFile(file: File): boolean {
  return /\.zip$/i.test(file.name)
}

function baseName(path: string): string {
  return path.split('/').pop() ?? path
}

/** Windows ZIPs often carry Korean names in CP949 without the UTF-8 flag */
function decodeName(bytes: Uint8Array | string[] | string): string {
  if (typeof bytes === 'string') return bytes
  if (Array.isArray(bytes)) return bytes.join('')
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return new TextDecoder('euc-kr').decode(bytes)
  }
}

export class ZipOpenError extends Error {}

/** the documents inside a ZIP, as Files (folders inside are flattened to their names) */
export async function filesFromZip(
  zipFile: File,
  limit = 1000,
  skipped = () => {},
): Promise<File[]> {
  if (zipFile.size > ZIP_OPEN_LIMIT_BYTES)
    throw new ZipOpenError(zipFile.name + '은 500MB가 넘어서 열 수 없어요.')
  const bytes = new Uint8Array(await zipFile.arrayBuffer())
  try {
    await assertZipInflatesWithinLimits(bytes, {
      ...DEFAULT_ZIP_LIMITS,
      maxTotalBytes: ZIP_OPEN_LIMIT_BYTES,
    })
  } catch {
    throw new ZipOpenError(zipFile.name + '은 열 수 없는 압축 파일이에요.')
  }
  let zip: JSZip
  try {
    zip = await JSZip.loadAsync(bytes, { decodeFileName: decodeName, checkCRC32: true })
    // The shared gate rejects ZIP64. JSZip indexes decoded paths by name, silently
    // replacing earlier entries on collision. Compare against the gated directory.
    const view = new DataView(bytes.buffer)
    let end = bytes.length - 22
    while (end >= 0 && view.getUint32(end, true) !== 0x06054b50) end--
    if (end < 0 || view.getUint16(end + 10, true) !== Object.keys(zip.files).length)
      throw new Error('Ambiguous ZIP')
  } catch {
    throw new ZipOpenError(
      zipFile.name + '을 풀지 못했어요. 암호가 걸렸거나 깨진 파일일 수 있어요.',
    )
  }
  const out: File[] = []
  for (const entry of Object.values(zip.files)) {
    if (entry.dir) continue
    const name = baseName(entry.name)
    if (
      isJunkFile(name) &&
      (!name.startsWith('._') || entry.name.split('/').includes('__MACOSX'))
    ) {
      skipped()
      continue
    }
    if (!name || out.length >= limit) throw new Error('Invalid selection')
    const blob = await entry.async('blob')
    out.push(new File([blob], name, { lastModified: entry.date?.getTime() ?? Date.now() }))
  }
  return out
}

/** A selection succeeds as a whole, or none of it reaches the list. */
export async function collectFiles(picked: File[], room: number) {
  const files: File[] = []
  let skipped = 0
  for (const file of picked) {
    if (isZipFile(file)) {
      const entries = await filesFromZip(file, room - files.length, () => {
        skipped++
      })
      if (!entries.length) throw new Error('Empty ZIP')
      files.push(...entries)
    } else if (file.webkitRelativePath && isJunkFile(file.name) && !file.name.startsWith('._'))
      skipped++
    else files.push(file)
    if (files.length > room) throw new Error('Too many files')
  }
  if (!files.length) throw new Error('Empty selection')
  return { files, skipped }
}

// minimal types for the drag-and-drop folder entries (webkitGetAsEntry)
interface DropEntry {
  isFile: boolean
  isDirectory: boolean
  name: string
  file?: (ok: (file: File) => void, fail: (err: unknown) => void) => void
  createReader?: () => {
    readEntries: (ok: (entries: DropEntry[]) => void, fail: (err: unknown) => void) => void
  }
}

async function walk(entry: DropEntry, out: File[], limit: number): Promise<void> {
  if (out.length >= limit && entry.isFile) throw new Error('Too many files')
  if (entry.isFile && entry.file) {
    out.push(await new Promise<File>((ok, fail) => entry.file!(ok, fail)))
    return
  }
  if (!entry.isDirectory || !entry.createReader) throw new Error('Unreadable entry')
  const reader = entry.createReader()
  // readEntries hands out the folder in pieces until it returns an empty list
  for (;;) {
    const part = await new Promise<DropEntry[]>((ok, fail) => reader.readEntries(ok, fail))
    if (part.length === 0) break
    for (const child of part) await walk(child, out, limit)
  }
}

/** every file in what was dropped, going into dropped folders */
export async function filesFromDrop(data: DataTransfer, limit: number): Promise<File[]> {
  const entries: DropEntry[] = []
  for (const item of Array.from(data.items)) {
    const entry = (
      item as DataTransferItem & { webkitGetAsEntry?: () => DropEntry | null }
    ).webkitGetAsEntry?.()
    if (entry) entries.push(entry)
  }
  if (entries.length === 0) return Array.from(data.files)
  if (entries.length !== Array.from(data.items).filter((item) => item.kind === 'file').length)
    throw new Error('Incomplete drop')
  const out: File[] = []
  for (const entry of entries) await walk(entry, out, limit)
  return out
}
