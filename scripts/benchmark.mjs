import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseOptions, settings } from '../packages/delete-dir/dist/options.js'
import { scan } from '../packages/delete-dir/dist/scanner.js'

const root = await mkdtemp(join(tmpdir(), 'wf-dd-bench-'))
const projects = 100
const files = 20
const content = Buffer.alloc(256)
const options = parseOptions(await settings({}))
try {
  for (let project = 0; project < projects; project++) {
    const path = join(root, String(project), 'node_modules', 'pkg')
    await mkdir(path, { recursive: true })
    await Promise.all(
      Array.from({ length: files }, (_, i) => writeFile(join(path, String(i)), content)),
    )
  }
  const times = []
  for (let i = 0; i < 6; i++) {
    const start = performance.now()
    const result = await scan(root, options)
    const elapsed = performance.now() - start
    assert.deepEqual(result.errors, [])
    assert.equal(result.candidates.length, projects)
    assert.equal(
      result.candidates.reduce((sum, item) => sum + item.bytes, 0),
      projects * files * content.length,
    )
    if (i) times.push(elapsed)
  }
  times.sort((a, b) => a - b)
  console.log(
    JSON.stringify({
      platform: process.platform,
      node: process.version,
      projects,
      files: files * projects,
      medianMs: Number(times[2].toFixed(2)),
    }),
  )
} finally {
  await rm(root, { recursive: true, force: true })
}
