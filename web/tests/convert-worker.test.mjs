import assert from 'node:assert/strict'
import { fork } from 'node:child_process'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'

const root = process.env.WEB_APP_ROOT || resolve(import.meta.dirname, '../..')
const worker = resolve(import.meta.dirname, '../runtime/convert-worker.cjs')
const built = existsSync(join(root, 'apps/shell/out/main/index.js'))
const chrome = process.env.WEB_PDF_CHROMIUM
const marker = '\ud55c\uae00\ubb38\uc11c'

async function convert(extension, format, bytes) {
  const cwd = await mkdtemp(join(tmpdir(), 'convert-test-'))
  const env = { PATH: process.env.PATH, WEB_APP_ROOT: root }
  if (chrome) env.WEB_PDF_CHROMIUM = chrome
  if (process.env.WEB_SOFFICE) env.WEB_SOFFICE = process.env.WEB_SOFFICE
  for (const key of ['HOME', 'TMPDIR', 'TMP', 'TEMP', 'XDG_CACHE_HOME', 'WEB_SESSION_DIR'])
    env[key] = cwd
  try {
    const file = join(cwd, `input.${extension}`)
    if (!bytes) await symlink(worker, file)
    else await writeFile(file, Buffer.from(bytes))
    const child = fork(worker, [extension, format], {
      cwd,
      env,
      detached: true,
      serialization: 'advanced',
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    })
    const messages = []
    let output = 0
    for (const stream of [child.stdout, child.stderr])
      stream.on('data', (chunk) => (output += chunk.length))
    child.on('message', (message) => messages.push(message))
    const timeout = setTimeout(() => child.kill(), 30000)
    const [code] = await once(child, 'close')
    clearTimeout(timeout)
    assert.equal(code, 0)
    assert.equal(output, 0)
    if (format === 'md' || (extension === 'hwpx' && format === 'pdf')) {
      assert.equal(messages.length, 2)
      const { browserPid } = messages.shift()
      assert.ok(Number.isSafeInteger(browserPid) && browserPid > 1)
      assert.throws(() => process.kill(browserPid, 0), { code: 'ESRCH' })
    }
    assert.equal(messages.length, 1)
    return messages[0]
  } finally {
    await rm(cwd, { recursive: true, force: true })
  }
}

test(
  'refuses a symlink instead of opening a path outside the request',
  { skip: process.platform === 'win32' },
  async () => {
    const result = await convert('hwpx', 'hwp')
    assert.equal(result.error, 'conversion_failed')
  },
)

test('rejects malformed input without leaking diagnostics', { skip: !built }, async () => {
  const result = await convert('hwpx', 'hwp', Buffer.from(marker))
  assert.equal(result.ok, false)
  assert.ok(result.error && !result.error.includes(marker) && !result.error.includes('input.'))
})

test('one job returns binary output and the existing preview', { skip: !built }, async () => {
  const { markdownToHwpx } = await import('kordoc')
  const result = await convert('hwpx', 'hwp', await markdownToHwpx(marker))
  assert.equal(result.ok, true)
  assert.equal(result.extension, 'hwp')
  assert.ok(result.bytes instanceof Uint8Array && result.bytes[0] === 0xd0)
  assert.ok(result.previewSvg?.includes('<svg'))
})

test('Hangul PDF retains selectable text', { skip: !built || !chrome }, async () => {
  const { markdownToHwpx } = await import('kordoc')
  const result = await convert('hwpx', 'pdf', await markdownToHwpx(marker))
  assert.equal(result.ok, true)
  assert.ok(Buffer.from(result.bytes).equals(result.previewPdf))
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs')
  const task = getDocument({ data: new Uint8Array(result.bytes), verbosity: 0 })
  try {
    const page = await (await task.promise).getPage(1)
    const { items } = await page.getTextContent()
    assert.ok(
      items
        .map((item) => item.str)
        .join('')
        .replace(/\s/g, '')
        .includes(marker),
    )
  } finally {
    await task.destroy()
  }
})

test('Word export uses the built hidden editor offline', { skip: !built || !chrome }, async () => {
  const { Document, Paragraph, Packer } = await import('docx')
  const doc = new Document({ sections: [{ children: [new Paragraph(marker)] }] })
  const result = await convert('docx', 'md', await Packer.toBuffer(doc))
  assert.equal(result.ok, true)
  assert.ok(Buffer.from(result.bytes).toString().includes(marker))
})

test(
  'Office to PDF runs the configured server converter',
  { skip: !built || !process.env.WEB_SOFFICE },
  async () => {
    const { Document, Paragraph, Packer } = await import('docx')
    const doc = new Document({ sections: [{ children: [new Paragraph(marker)] }] })
    const result = await convert('docx', 'pdf', await Packer.toBuffer(doc))
    assert.equal(result.ok, true)
    assert.ok(result.bytes instanceof Uint8Array && result.bytes[0] === 0x25)
  },
)
