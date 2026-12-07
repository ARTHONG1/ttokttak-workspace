import { mkdtempSync, existsSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

// the web edition's Vertex access in each work space (plain CommonJS, no build)
const runtime = join(__dirname, '..', '..', '..', 'web', 'runtime', 'vertex-auth.cjs')
const originalFetch = globalThis.fetch
const saved = { ...process.env }
let shared = ''

/** a fresh copy of the module with these settings, its fetch patch on top of `answer` */
function loadVertex(answer: (url: string) => number): string[] {
  shared = mkdtempSync(join(tmpdir(), 'vertex-shared-'))
  Object.assign(process.env, {
    WEB_SHARED_TMP: shared,
    // a work space's own temporary folder, as the gateway starts it (gateway.mjs TMPDIR)
    TMPDIR: mkdtempSync(join(tmpdir(), 'work-space-')),
    VERTEX_ACCESS_TOKEN: 'tok',
    WEB_BASIC_MODEL: 'gemini-3.1-flash-lite',
    WEB_FALLBACK_MODELS: 'gemini-3.5-flash-lite',
  })
  const asked: string[] = []
  globalThis.fetch = (async (input: string) => {
    asked.push(input)
    return new Response('{}', { status: answer(input) })
  }) as typeof fetch
  const require = createRequire(__filename)
  delete require.cache[runtime]
  require(runtime).install()
  return asked
}

const url = (model: string) =>
  'https://aiplatform.googleapis.com/v1/projects/p/locations/global/publishers/google/models/' +
  model +
  ':streamGenerateContent?alt=sse'

afterEach(() => {
  globalThis.fetch = originalFetch
  for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key]
  Object.assign(process.env, saved)
  rmSync(shared, { recursive: true, force: true })
})

describe('vertex-auth fallback', () => {
  it('goes on to the next model on 503 too, and notes only a 429 where every work space sees it', async () => {
    const asked = loadVertex((u) => (u.includes('3.1-flash-lite') ? 503 : 200))
    const res = await fetch(url('gemini-3.1-flash-lite'), { method: 'POST', body: '{}' })
    expect(res.status).toBe(200)
    expect(asked.map((u) => /models\/([^:]+)/.exec(u)?.[1])).toEqual([
      'gemini-3.1-flash-lite',
      'gemini-3.5-flash-lite',
    ])
    expect(existsSync(join(shared, 'vertex-refused-gemini-3.1-flash-lite'))).toBe(false)

    const refusedAsked = loadVertex((u) => (u.includes('3.1-flash-lite') ? 429 : 200))
    await fetch(url('gemini-3.1-flash-lite'), { method: 'POST', body: '{}' })
    expect(refusedAsked).toHaveLength(2)
    expect(existsSync(join(shared, 'vertex-refused-gemini-3.1-flash-lite'))).toBe(true)
  })
})
