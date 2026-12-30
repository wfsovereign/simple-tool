import { spawnSync } from 'node:child_process'
import { existsSync, renameSync } from 'node:fs'
import { mkdir, mkdtemp, realpath, rename, rm, symlink, utimes, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join, parse } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { clean } from '../src/cleaner.js'
import { names, parseOptions, settings } from '../src/options.js'
import { askNames } from '../src/prompts.js'
import { scanRoot } from '../src/safety.js'
import { scan } from '../src/scanner.js'

const trash = vi.hoisted(() => vi.fn())
vi.mock('trash', () => ({ default: trash }))
vi.mock('@inquirer/prompts', () => ({
  input: async (options: { default: string }) => options.default,
}))
let root: string
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'space-dd-test-')))
  vi.stubEnv('XDG_CONFIG_HOME', root)
  trash.mockReset()
})
afterEach(async () => {
  vi.unstubAllEnvs()
  await rm(root, { recursive: true, force: true })
})

async function dir(relative: string, content?: string) {
  const path = join(root, relative)
  await mkdir(path, { recursive: true })
  if (content) await writeFile(join(path, 'data'), content)
  return path
}

async function find(flags = {}) {
  return scan(root, parseOptions(await settings(flags)))
}

function cli(...args: string[]) {
  const bin = fileURLToPath(new URL('../bin/space', import.meta.url))
  return spawnSync(process.execPath, [bin, 'dd', root, ...args], {
    encoding: 'utf8',
    timeout: 10000,
    env: { ...process.env, XDG_CONFIG_HOME: root },
  })
}

it.each(['', ' , ', '..', '.', '/usr', 'a\\b', '.git', '*'])(
  'rejects unsafe target %j',
  (input) => {
    expect(() => names(input, true)).toThrow()
  },
)

it('uses exact names, strips empty parts, excludes exact subtrees and measures hidden contents once', async () => {
  const target = await dir('node_modules_backup/tester/node_modules', '123')
  await dir('node_modules_backup/tester/node_modules/.cache/node_modules', '4567')
  await dir('node_modules_backup/other')
  await dir('node_modules_old')
  await dir('test/node_modules')
  await dir('.hidden/node_modules')
  await dir('src/node_modules')
  const { candidates } = await find({
    target: ' node_modules, node_modules, ',
    exclude: 'src, test',
  })
  expect(candidates).toMatchObject([{ path: target, bytes: 7 }])
})

it('allows explicit hidden targets and default-excluded names but respects explicit exclusions', async () => {
  await dir('dist')
  await dir('.cache')
  expect((await find({ target: 'dist,.cache' })).candidates).toHaveLength(2)
  expect((await find({ target: 'dist', exclude: 'dist' })).candidates).toHaveLength(0)
})

it('keeps user exclusions when accepting interactive defaults after a preview', async () => {
  await dir('build')
  await dir('dist')
  await dir('space')
  await writeFile(
    join(root, 'space/config.json'),
    JSON.stringify({
      dd: { target: 'build,dist', exclude: 'build' },
    }),
  )
  const input = await settings({})
  const preview = await scan(root, parseOptions(input))
  const accepted = await askNames(input.target, input.exclude)
  const interactive = await scan(root, parseOptions({ ...input, ...accepted }))
  expect(interactive.candidates).toEqual(preview.candidates)
  expect(interactive.candidates).toMatchObject([{ path: join(root, 'dist') }])
})

it('filters by latest modification, counts logical bytes and sorts', async () => {
  const old = await dir('a/node_modules', '01')
  const recent = await dir('b/node_modules', '1234')
  const stamp = new Date(Date.now() - 5 * 86400000)
  await utimes(old, stamp, stamp)
  await utimes(recent, stamp, stamp)
  await utimes(join(old, 'data'), stamp, stamp)
  expect((await find()).candidates.map((c) => c.path)).toEqual([recent, old])
  expect((await find({ sort: 'mtime' })).candidates.map((c) => c.path)).toEqual([old, recent])
  expect((await find({ olderThan: '2d' })).candidates).toMatchObject([{ path: old }])
  expect((await find({ minSize: '0.003KB' })).candidates).toMatchObject([{ path: recent }])
})

it('ignores directory links and rejects a redirected target during cleanup', async () => {
  const external = await dir('untouched', 'keep')
  const target = await dir('node_modules')
  const alias = join(root, 'alias')
  await symlink(external, alias, 'junction')
  await expect(scanRoot(alias)).rejects.toThrow()
  const { candidates } = await find({ target: 'alias,node_modules' })
  expect(candidates).toHaveLength(1)
  await rename(target, join(root, 'previous'))
  await symlink(external, target, 'junction')
  expect((await clean(root, candidates, true)).errors).toHaveLength(1)
  expect(existsSync(join(external, 'data'))).toBe(true)
})

it('rejects the home directory and filesystem root', async () => {
  await expect(scanRoot(homedir())).rejects.toThrow()
  await expect(scanRoot(parse(root).root)).rejects.toThrow()
})

it('continues after a replaced directory without deleting its replacement', async () => {
  const target = await dir('a/node_modules')
  const ok = await dir('b/node_modules')
  const { candidates } = await find()
  await rename(target, join(root, 'moved'))
  await dir('a/node_modules', 'replacement')
  const result = await clean(root, candidates, true)
  expect(result.errors).toMatchObject([{ path: target }])
  expect(result.completed).toMatchObject([{ path: ok }])
  expect(existsSync(target)).toBe(true)
})

it('never falls back to deletion when trash fails or silently does nothing', async () => {
  const first = await dir('project [1]/node_modules')
  const second = await dir('project 1/node_modules')
  trash.mockRejectedValueOnce(new Error('unavailable')).mockResolvedValueOnce(undefined)
  const { candidates } = await find()
  const result = await clean(root, candidates, false)
  expect(result.errors).toHaveLength(2)
  expect(trash).toHaveBeenCalledWith(first, { glob: false })
  expect([first, second].every((p) => existsSync(p))).toBe(true)
})

it('previews with JSON alone, applying CLI overrides and no side effects', async () => {
  const target = await dir('build', 'test')
  const config = join(root, 'config.json')
  await writeFile(config, JSON.stringify({ target: 'build', minSize: '1GiB' }))
  const response = cli('--config', config, '--min-size', '4B', '--json')
  expect(response.status).toBe(0)
  expect(response.stderr).toBe('')
  expect(JSON.parse(response.stdout)).toMatchObject({
    dryRun: true,
    action: 'trash',
    items: [{ status: 'preview', bytes: 4, path: target }],
  })
  expect(existsSync(target)).toBe(true)
})

it('blocks destructive settings from config', async () => {
  const config = join(root, 'config.json')
  await writeFile(config, JSON.stringify({ yes: true }))
  await expect(settings({ config })).rejects.toThrow()
})

it('refuses implicit non-interactive cleanup and invalid arguments', async () => {
  const target = await dir('node_modules')
  expect(cli().status).toBe(1)
  for (const args of [
    ['--yes', '--dry-run'],
    ['--min-size', '-1'],
    ['--older-than', '90'],
    ['--sort', 'bad'],
  ]) {
    const response = cli('--json', ...args)
    expect(response.status).toBe(1)
    expect(JSON.parse(response.stdout).error).toBeTruthy()
  }
  expect(existsSync(target)).toBe(true)
})

it('only removes matching fixtures after explicit permanent confirmation', async () => {
  const target = await dir('node_modules', 'abc')
  const keep = await dir('node_modules.bak')
  expect(cli('--dry-run', '--permanent').status).toBe(0)
  expect(existsSync(target)).toBe(true)
  const response = cli('--json', '--yes', '--permanent')
  expect(response.status).toBe(0)
  expect(JSON.parse(response.stdout)).toMatchObject({
    succeeded: 1,
    failed: 0,
    processedBytes: 3,
    items: [{ status: 'deleted' }],
  })
  expect(existsSync(target)).toBe(false)
  expect(existsSync(keep)).toBe(true)
})

it('refuses cleanup when a preview flag follows a missing option value', async () => {
  const target = await dir('node_modules')
  const result = cli('--json', '--exclude', '--dry-run', '--yes', '--permanent')
  expect(result.status).toBe(1)
  expect(existsSync(target)).toBe(true)
})

it.each(['--help', '-h', '--version', '--target', '--older-than'])(
  'does not consume %s as a missing exclusion and then clean',
  async (flag) => {
    const target = await dir('node_modules')
    const result = cli('--yes', '--permanent', '--exclude', flag)
    expect(result.status).toBe(1)
    expect(existsSync(target)).toBe(true)
  },
)

it('prevents incomplete scans from entering the cleanup list', async () => {
  const target = await dir('a/node_modules', 'data')
  const ok = await dir('b/node_modules')
  const options = parseOptions(await settings({}))
  const result = await scan(root, options, (_, path) => {
    if (path === target) renameSync(target, join(root, 'moved'))
  })
  expect(result.errors).toMatchObject([{ path: target }])
  expect(result.candidates).toMatchObject([{ path: ok }])
})

it('moves through the trash adapter and reports the outcome', async () => {
  const target = await dir('node_modules')
  const destination = join(root, 'mock-trash')
  trash.mockImplementation((path: string) => rename(path, destination))
  const { candidates } = await find()
  const result = await clean(root, candidates, false)
  expect(result.errors).toEqual([])
  expect(result.completed).toMatchObject([{ path: target }])
  expect(existsSync(destination)).toBe(true)
})
