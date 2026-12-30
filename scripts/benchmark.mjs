import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseOptions, settings } from '../packages/cli/dist/options.js'
import { scan } from '../packages/cli/dist/scanner.js'

const bin = fileURLToPath(new URL('../packages/cli/bin/space', import.meta.url))
const root = await mkdtemp(join(tmpdir(), 'space-bench-'))
process.env.XDG_CONFIG_HOME = root
const options = parseOptions(await settings({}))

function median(values) {
  return Number(values.sort((a, b) => a - b)[2].toFixed(2))
}

// Measure the child, not the fixture generator. Exclude the warm-up run.
function profile(name, args, check) {
  const times = []
  const memory = []
  const hook = `data:text/javascript,${encodeURIComponent('process.on("exit",()=>console.error(process.resourceUsage().maxRSS))')}`
  for (let i = 0; i < 6; i++) {
    const start = performance.now()
    const child = spawnSync(process.execPath, ['--import', hook, bin, ...args], {
      encoding: 'utf8',
    })
    const elapsed = performance.now() - start
    assert.equal(child.status, 0, child.stderr)
    if (check) check(JSON.parse(child.stdout))
    const rss = Number(child.stderr) / 1024
    assert.ok(Number.isFinite(rss))
    if (i) {
      times.push(elapsed)
      memory.push(rss)
    }
  }
  console.log(JSON.stringify({ name, medianMs: median(times), peakRssMiB: median(memory) }))
}

async function fixture(path, count, content) {
  await mkdir(path, { recursive: true })
  for (let start = 0; start < count; start += 50) {
    await Promise.all(
      Array.from({ length: Math.min(count - start, 50) }, (_, i) =>
        writeFile(join(path, String(start + i)), content),
      ),
    )
  }
}

async function large(wide) {
  const name = wide ? 'wide' : 'mixed'
  const dir = join(root, name)
  const empty = Buffer.alloc(0)
  if (wide) await fixture(join(dir, 'node_modules'), 100000, empty)
  else {
    for (let i = 0; i < 2000; i++) {
      await fixture(join(dir, String(Math.floor(i / 20)), 'node_modules', String(i)), 50, empty)
    }
  }
  profile(`${name}-100k-dd`, ['dd', dir, '--json'], (report) => {
    assert.equal(report.matched, wide ? 1 : 100)
    assert.equal(report.visited, wide ? 2 : 2201)
  })
  profile(`${name}-100k-du`, ['du', dir, '--json'], (report) => {
    assert.equal(report.complete, true)
    assert.equal(report.matched, wide ? 1 : 100)
  })
  await rm(dir, { recursive: true })
}

try {
  console.log(JSON.stringify({ platform: process.platform, node: process.version }))
  profile('startup', ['--help'])
  const content = Buffer.alloc(256)
  for (let project = 0; project < 100; project++) {
    await fixture(join(root, String(project), 'node_modules', 'pkg'), 20, content)
  }
  const times = []
  for (let i = 0; i < 6; i++) {
    const start = performance.now()
    const result = await scan(root, options)
    const elapsed = performance.now() - start
    assert.deepEqual(result.errors, [])
    assert.equal(result.visited, 301)
    assert.equal(result.candidates.length, 100)
    assert.equal(
      result.candidates.reduce((sum, item) => sum + item.bytes, 0),
      2000 * content.length,
    )
    if (i) times.push(elapsed)
  }
  console.log(JSON.stringify({ name: 'scan-only-2k', medianMs: median(times) }))
  profile('du-2k', ['du', root, '--json'], (report) =>
    assert.equal(report.bytes, 2000 * content.length),
  )
  if (process.argv.includes('--large')) {
    await large(false)
    await large(true)
  }
} finally {
  await rm(root, { recursive: true, force: true })
}
