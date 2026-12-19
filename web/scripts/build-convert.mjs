// Build only the web page. Read the existing conversion graph at build time so that
// neither the renderer nor the gateway needs the shell source tree in production.
import { writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { build } from 'vite'
import {
  CONVERT_EXTENSIONS,
  sourceKindOf,
  targetsFor,
  routeFor,
} from '../../apps/shell/src/main/document-convert/routes.ts'

const localSteps = new Set(['images-pdf', 'hwp-container', 'docx-odt', 'odt-docx', 'pdf-png'])
const catalog = {}
for (const ext of CONVERT_EXTENSIONS) {
  const source = sourceKindOf('input.' + ext)
  const targets = targetsFor(source, 'web')
  if (!targets.length) continue
  catalog[ext] = targets.map((target) => ({
    ...target,
    local: routeFor(source, target.format, 'web').steps.every((step) => localSteps.has(step)),
  }))
}
const root = fileURLToPath(new URL('../convert/', import.meta.url))
const outDir = join(root, '../runtime/client/convert/out')
await build({
  root,
  base: '/__web/convert/out/',
  configFile: false,
  define: { __CONVERT_CATALOG__: JSON.stringify(catalog) },
  build: { outDir, emptyOutDir: true, target: 'es2022' },
})
await writeFile(join(outDir, 'catalog.json'), JSON.stringify(catalog))
