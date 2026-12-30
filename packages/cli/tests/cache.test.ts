import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { inspect, prune, type Run } from '../src/cache.js'

let root: string
let store: string
const bin = fileURLToPath(new URL('../bin/space', import.meta.url))
const runner: Run = async (_tool, args) => {
  if (args[0] === '--version') return '11.15.1'
  if (args[0] === 'config') return root
  if (args[1] === 'path') return store
  throw new Error('Unexpected write')
}

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'space-cache-')))
  store = join(root, 'v11')
  await mkdir(join(store, 'files'), { recursive: true })
  await writeFile(join(store, 'index.db'), 'fixture')
  vi.stubEnv('GRADLE_USER_HOME', join(root, 'gradle'))
  vi.stubEnv('npm_config_cache', join(root, 'npm'))
})
afterEach(async () => {
  vi.unstubAllEnvs()
  await rm(root, { recursive: true, force: true })
})

it('measures a custom store and invokes only read-only probes during preview', async () => {
  const command = vi.fn(runner)
  expect(await inspect('pnpm', command)).toMatchObject({
    path: store,
    source: 'pnpm config store-dir',
    state: 'available',
    operation: 'pnpm store prune',
    bytes: 7,
  })
  expect(command.mock.calls).toEqual([
    ['pnpm', ['--version']],
    ['pnpm', ['config', 'get', 'store-dir']],
  ])
  expect(await readdir(store)).toEqual(['files', 'index.db'])
})
it('detects npm and Gradle overrides but refuses to prune them', async () => {
  for (const [tool, folder] of [
    ['npm', 'npm/_cacache'],
    ['gradle', 'gradle/caches/modules-2'],
  ] as const) {
    await mkdir(join(root, folder), { recursive: true })
    await writeFile(join(root, folder, 'data'), '1234')
    const item = await inspect(tool, runner)
    expect(item).toMatchObject({ state: 'available', operation: null, bytes: 4 })
    const command = vi.fn(runner)
    expect((await prune(item, command)).status).toBe('failed')
    expect(command).not.toHaveBeenCalled()
  }
})
it('fails closed for unavailable tools, unsupported versions, unknown directories and locks', async () => {
  const missing = await inspect('pnpm', async () => {
    throw Object.assign(new Error('not installed'), { code: 'ENOENT' })
  })
  expect(missing).toMatchObject({ state: 'missing', reason: 'not installed', operation: null })
  expect((await inspect('pnpm', async () => '12.0.0')).state).toBe('unknown')
  const item = await inspect('pnpm', runner)
  await writeFile(join(store, 'store.lock'), '')
  expect(await inspect('pnpm', runner)).toMatchObject({ state: 'busy', operation: null })
  expect(await prune(item, runner)).toMatchObject({
    status: 'failed',
    message: expect.stringContaining('in use'),
  })
  await rm(join(store, 'index.db'))
  expect(await inspect('pnpm', runner)).toMatchObject({ state: 'unknown', operation: null })
})

it('checks scope and version again, propagates child exit codes and never falls back to rm', async () => {
  const item = await inspect('pnpm', runner)
  const command = vi.fn<Run>(async (tool, args) => {
    if (args[1] === 'prune') throw Object.assign(new Error('store busy'), { code: 17 })
    return runner(tool, args)
  })
  expect(await prune(item, command)).toMatchObject({
    status: 'failed',
    exitCode: 17,
    message: 'store busy',
    freedBytes: null,
  })
  expect(command).toHaveBeenLastCalledWith('pnpm', [
    'store',
    'prune',
    `--store-dir=${root}`,
    '--no-force',
  ])
  expect(await readFile(join(store, 'index.db'), 'utf8')).toBe('fixture')
  expect((await prune({ ...item, version: '11.1.0' }, runner)).message).toMatch(/changed/)
  expect(
    (await prune(item, (t, a) => (a[1] === 'path' ? Promise.resolve(root) : runner(t, a)))).message,
  ).toMatch(/Unexpected pnpm/)
  expect(
    await prune(item, (t, a) => (a[1] === 'prune' ? Promise.resolve('ok') : runner(t, a))),
  ).toMatchObject({ status: 'pruned', exitCode: 0, freedBytes: null })
})

it('reports missing tools in JSON, rejects unattended apply and unsupported maintenance', () => {
  for (const args of [
    ['list'],
    ['inspect', 'pnpm'],
    ['prune', 'gradle', '--dry-run'],
    ['prune', 'pnpm', '--apply'],
  ]) {
    const result = spawnSync(process.execPath, [bin, 'cache', ...args, '--json'], {
      env: { ...process.env, PATH: root, HOME: root, USERPROFILE: root },
      cwd: root,
      encoding: 'utf8',
      timeout: 10000,
    })
    expect(result.status).toBe(args[0] === 'prune' ? 1 : 0)
    const report = JSON.parse(result.stdout)
    if (args.includes('--apply')) expect(report.error).toContain('interactive')
    else expect(report.items[0].state).toBe('missing')
  }
})
