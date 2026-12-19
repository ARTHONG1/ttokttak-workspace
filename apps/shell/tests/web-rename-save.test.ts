import { applyAnswers, finalNames, prepare } from '../src/renderer/src/rename-web/rename-review'
import JSZip from 'jszip'
import { expect, it } from 'vitest'
import {
  resolveDuplicates,
  sanitizeStem,
  splitName,
} from '../src/renderer/src/rename-web/rename-core'
import { buildZip, checkedItems, verifyZip } from '../src/renderer/src/rename-web/rename-save'
import { collectFiles, filesFromZip } from '../src/renderer/src/rename-web/rename-zip'

function sample(count: number) {
  const rows = Array.from({ length: count }, (_, i) => ({
    id: String(i),
    file: new File([String(i)], i ? '원본.PDF' : '이름바꾸기_목록.csv'),
  }))
  const { names } = resolveDuplicates(rows.map((r, i) => (i ? '문서.PDF' : r.file.name)))
  const finals = new Map(rows.map((row, i) => [row.id, { name: names[i], review: false }]))
  return { rows, finals }
}

it('preserves long extensions and refuses to truncate at the page limit', async () => {
  expect(splitName('file.longextension').ext).toBe('.longextension')
  await expect(collectFiles(Array(1001).fill(new File(['a'], 'doc.pdf')), 1000)).rejects.toThrow()
})

it('fits numbered Unicode names into 255 bytes and avoids device names', () => {
  expect(sanitizeStem('CON.사본')).toBe('CON_.사본')
  const { names } = resolveDuplicates(Array(100).fill('한'.repeat(90) + '.pdf'))
  expect(new Set(names).size).toBe(100)
  expect(names.every((n) => Buffer.byteLength(n) <= 255 && n.endsWith('.pdf'))).toBe(true)
  expect(resolveDuplicates(['한.pdf', '한.PDF'.normalize('NFD')]).renamed).toEqual([false, true])
})

it('rejects collapsed input ZIP entries rather than reporting a partial import', async () => {
  const zip = new JSZip().file('a.txt', 'a').file('b.txt', 'b')
  const bytes = await zip.generateAsync({ type: 'nodebuffer' })
  for (let i = bytes.indexOf('b.txt'); i >= 0; i = bytes.indexOf('b.txt')) bytes[i] = 97
  await expect(filesFromZip(new File([bytes], 'in.zip'))).rejects.toThrow()
})

it('imports whole selections only, keeping equal basenames and explicit user files', async () => {
  const zip = new JSZip().file('a/x.pdf', '1').file('b/x.pdf', '2')
  const file = new File([await zip.generateAsync({ type: 'arraybuffer' })], 'in.zip')
  const plain = new File(['3'], '._문서.pdf')
  await expect(collectFiles([plain, file], 2)).rejects.toThrow()
  await expect(collectFiles([plain, new File(['bad'], 'x.zip')], 3)).rejects.toThrow()
  const { files } = await collectFiles([plain, file], 3)
  expect((await Promise.all(files.map((f) => f.text()))).sort()).toEqual(['1', '2', '3'])
})

it('verifies a single direct download; rejects missing, duplicate and unsafe results', () => {
  const { rows, finals } = sample(1)
  expect(checkedItems(rows, finals)[0].file).toBe(rows[0].file)
  expect(() => checkedItems(rows, new Map())).toThrow()
  for (const name of ['../x.csv', 'x.pdf', 'con.csv', 'x\u202e.csv', 'x'.repeat(252) + '.csv']) {
    expect(() => checkedItems(rows, new Map([['0', { name, review: false }]]))).toThrow()
  }
  finals.get('0')!.review = true
  expect(checkedItems(rows, finals)[0].name).toBe(finals.get('0')!.name)
  const two = sample(3)
  two.finals.get('2')!.name = '문서.PDF'
  expect(() => checkedItems(two.rows, two.finals)).toThrow()
  expect(() => checkedItems([rows[0], rows[0]], finals)).toThrow()
})

it('rejects a ZIP with swapped content even when names and sizes match', async () => {
  const { rows, finals } = sample(2)
  const items = checkedItems(rows, finals)
  const zip = new JSZip().file(items[0].name, '1').file(items[1].name, '0')
  await expect(verifyZip(await zip.generateAsync({ type: 'arraybuffer' }), items)).rejects.toThrow()
})

it.each([2, 50, 51, 100, 101, 500, 1000])(
  'returns exactly %i unchanged documents without a generated CSV',
  async (count) => {
    const { rows, finals } = sample(count)
    const items = checkedItems(rows, finals)
    const blob = await buildZip(items, () => {})
    const zip = await JSZip.loadAsync(await blob.arrayBuffer(), { checkCRC32: true })
    expect(Object.keys(zip.files)).toHaveLength(count)
    for (const [i, item] of items.entries())
      expect(await zip.files[item.name].async('string')).toBe(String(i))
  },
)

it('saves 97 verified sources after three exclusions and a selective retry', async () => {
  const all = Array.from({ length: 100 }, (_, i) => ({
    id: String(i),
    file: new File([String(i)], `doc${i}.pdf`),
    stem: `doc${i}`,
    ext: '.pdf',
    manual: null,
    planned: i % 11 === 0 ? null : 'same',
    excluded: [3, 11, 53].includes(i),
  }))
  const included = all.filter((r) => !r.excluded)
  const work = prepare(
    included,
    '',
    [],
    new Set(included.filter((r) => !r.planned).map((r) => r.id)),
  )
  const results = applyAnswers(
    all,
    work,
    work.payloads.map(({ names }) => ({
      mode: 'mapping',
      summary: '',
      items: names.map((n) => ({ ...n, stem: 'same' })),
    })),
  ).filter((r) => !r.excluded)
  const items = checkedItems(results, finalNames(results))
  const blob = await buildZip(items, () => {})
  const zip = await JSZip.loadAsync(await blob.arrayBuffer(), { checkCRC32: true })
  expect(Object.keys(zip.files)).toHaveLength(97)
  for (const [i, item] of items.entries())
    expect(await zip.files[item.name].async('string')).toBe(included[i].id)
})

it('detects single-byte corruption in both aligned and trailing unaligned bytes during fast verification', async () => {
  const payload = new Uint8Array(1027)
  for (let i = 0; i < payload.length; i++) payload[i] = i & 0xff
  const item = { id: '0', file: new File([payload], 'data.bin'), name: 'data.bin' }
  const progresses: number[] = []
  const blob = await buildZip([item], (p) => progresses.push(p))
  expect(blob.size).toBeGreaterThan(payload.length)
  expect(progresses.at(-1)).toBe(100)

  // Corrupt an aligned 4-byte region and an unaligned trailing byte.
  for (const offset of [100, 1026]) {
    const mutated = new Uint8Array(payload)
    mutated[offset] ^= 1
    const badZip = await new JSZip()
      .file(item.name, mutated, { binary: true })
      .generateAsync({ type: 'arraybuffer', compression: 'STORE' })
    await expect(verifyZip(badZip, [item])).rejects.toThrow('ZIP content mismatch')
  }
})
