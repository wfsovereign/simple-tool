import { spawnSync } from 'node:child_process'
import { renameSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { analyze } from '../src/du.js'
import { parseOptions, settings } from '../src/options.js'
import { scan } from '../src/scanner.js'

const bin = fileURLToPath(new URL('../bin/space', import.meta.url))
let sandbox: string
let root: string

beforeEach(async () => {
  sandbox = await realpath(await mkdtemp(join(tmpdir(), 'space-')))
  vi.stubEnv('XDG_CONFIG_HOME', sandbox)
  root = join(sandbox, 'workspace')
  await mkdir(root)
})

afterEach(async () => {
  vi.unstubAllEnvs()
  await rm(sandbox, { recursive: true, force: true })
})

async function file(dir: string, bytes: number) {
  const path = join(root, dir)
  await mkdir(path, { recursive: true })
  await writeFile(join(path, 'data'), Buffer.alloc(bytes))
}

function cli(...args: string[]) {
  return spawnSync(process.execPath, [bin, ...args], {
    cwd: root,
    encoding: 'utf8',
    timeout: 10000,
  })
}

it('provides non-interactive help, version and subcommand help', async () => {
  const help = cli()
  expect(help.status).toBe(0)
  expect(help.stdout).toContain('Usage: space ')
  expect(help.stdout).toContain('Space ·')
  expect(help.stdout).toContain('du [options]')
  expect(help.stdout).toContain('dd [options]')
  const duHelp = cli('help', 'du').stdout
  expect(duHelp).toContain('Usage: space du ')
  expect(duHelp).toContain('--depth')
  const ddHelp = cli('dd', '--help').stdout
  expect(ddHelp).toContain('Usage: space dd ')
  expect(ddHelp).toContain('--dry-run')
  expect(cli('du', '--depth', '0').stderr).toContain('space:')
  const manifest = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
  expect(cli('--version').stdout.trim()).toBe(manifest.version)
})

it('keeps root files and nested bytes in the denominator and ignores symlinks', async () => {
  await file('.', 10)
  await file('A', 40)
  await file('A/sub', 20)
  await file('B', 30)
  await symlink(join(root, 'A'), join(root, 'alias'), 'junction')
  const response = cli('du', '--top', '1', '--depth', '1', '--json')
  expect(response.status).toBe(0)
  expect(response.stderr).toBe('')
  expect(JSON.parse(response.stdout)).toMatchObject({
    bytes: 100,
    visited: 4,
    complete: true,
    matched: 2,
    items: [{ path: join(root, 'A'), bytes: 60, percent: 60, depth: 1, complete: true }],
  })
  expect((await analyze(root, { depth: 2, minSize: '21B' })).items.map((row) => row.bytes)).toEqual(
    [60, 30],
  )
  expect((await analyze(root, { depth: 2 })).items.map((row) => row.bytes)).toEqual([60, 30, 20])
  expect(await readFile(join(root, 'A/sub/data'))).toEqual(Buffer.alloc(20))
})

it('counts hidden content and breaks ties by path', async () => {
  await file('dist', 2)
  await file('src', 2)
  await file('.hidden', 8)
  const report = await analyze(root, {})
  expect(report.bytes).toEqual(12)
  expect(report.items.map((item) => item.path)).toEqual(
    ['.hidden', 'dist', 'src'].map((p) => join(root, p)),
  )
  expect(cli('du').stdout).toContain('66.7%')
})

it('counts empty directories without a progress callback or division by zero', async () => {
  await mkdir(join(root, 'node_modules'))
  const result = await analyze(root, {})
  expect(result.items[0]?.percent).toBe(0)
  const options = parseOptions(await settings({}))
  const silent = await scan(root, options)
  const onProgress = vi.fn()
  expect(await scan(root, options, onProgress)).toEqual(silent)
  expect(silent.visited).toBe(2)
  expect(onProgress).toHaveBeenCalledTimes(2)
})

it('reports partial ancestors and preserves complete siblings when an entry disappears', async () => {
  await file('bad/inner', 80)
  await file('ok', 20)
  const inner = join(root, 'bad/inner')
  const report = await analyze(root, {}, (_, path) => {
    if (path === inner) renameSync(path, join(sandbox, 'moved'))
  })
  expect(report).toMatchObject({ complete: false, bytes: 20, errors: [{ path: inner }] })
  expect(report.items).toMatchObject([
    { complete: true, bytes: 20 },
    { complete: false, bytes: 0 },
  ])
})

it('reads one user config with command-specific settings and supports overrides', async () => {
  await file('build', 10)
  await file('src', 20)
  await mkdir(join(sandbox, 'space'))
  await writeFile(
    join(sandbox, 'space/config.json'),
    JSON.stringify({ dd: { target: 'build' }, du: { top: 1 } }),
  )
  expect(JSON.parse(cli('dd', '--json').stdout).items[0].path).toBe(join(root, 'build'))
  expect(JSON.parse(cli('du', '--json').stdout).items).toHaveLength(1)
  expect(JSON.parse(cli('du', '--top', '2', '--json').stdout).items).toHaveLength(2)
  const custom = join(sandbox, 'settings.json')
  await writeFile(custom, JSON.stringify({ du: { minSize: '1B' } }))
  expect(JSON.parse(cli('du', '--config', custom, '--json').stdout).items).toHaveLength(2)
  await writeFile(custom, JSON.stringify({ dd: { permanent: true } }))
  expect(cli('dd', '--config', custom, '--json').status).toBe(1)
})

it.each([
  ['--depth', '0'],
  ['--top', '-1'],
  ['--top', '2.5'],
  ['--min-size', 'bad'],
  ['--yes'],
  ['--permanent'],
])('rejects invalid or destructive du flags %s', (...args) => {
  const response = cli('du', ...args, '--json')
  expect(response.status).toBe(1)
  expect(JSON.parse(response.stdout).error).toBeTruthy()
  expect(response.stderr).toBe('')
})

it('does not miss entries across directory read batches', async () => {
  await Promise.all(Array.from({ length: 300 }, (_, i) => writeFile(join(root, String(i)), 'x')))
  expect(await analyze(root, {})).toMatchObject({
    bytes: 300,
    items: [],
    complete: true,
    visited: 1,
  })
})
