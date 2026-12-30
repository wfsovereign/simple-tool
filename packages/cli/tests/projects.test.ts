import { execFileSync, spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, realpath, rename, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Cache } from '../src/cache.js'
import * as cache from '../src/cache.js'
import { conflicting, executePlan, merge, unified } from '../src/clean.js'
import { projects } from '../src/project.js'
import { showProjects } from '../src/project-view.js'
import type { Candidate } from '../src/safety.js'

const { trash, confirm, select, input, checkbox } = vi.hoisted(() => ({
  trash: vi.fn(),
  confirm: vi.fn(),
  select: vi.fn(),
  input: vi.fn(),
  checkbox: vi.fn(),
}))
vi.mock('trash', () => ({ default: trash }))
vi.mock('@inquirer/prompts', () => ({
  confirm,
  select,
  input,
  checkbox,
}))
const bin = fileURLToPath(new URL('../bin/space', import.meta.url))
const old = new Date('2020-01-01T00:00:00Z')
let root: string
let repo: string
beforeEach(async () => {
  vi.resetAllMocks()
  select.mockResolvedValue('back')
  checkbox.mockImplementation(async ({ choices }: { choices: { value: unknown }[] }) =>
    choices.map((choice) => choice.value),
  )
  root = await realpath(await mkdtemp(join(tmpdir(), 'space-project-')))
  repo = join(root, 'repo')
  await mkdir(repo)
  vi.stubEnv('XDG_CONFIG_HOME', root)
  vi.stubEnv('GIT_CONFIG_GLOBAL', join(root, 'no-global'))
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1')
})
afterEach(async () => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  await rm(root, { recursive: true, force: true })
})
function cli(...args: string[]) {
  return spawnSync(process.execPath, [bin, ...args, '--json'], {
    cwd: root,
    encoding: 'utf8',
    timeout: 15000,
  })
}
async function file(path: string, text = '{}', source = false) {
  const full = join(repo, path)
  await mkdir(join(full, '..'), { recursive: true })
  await writeFile(full, text)
  if (source) await utimes(full, old, old)
}
function git(...args: string[]) {
  execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', ...args], {
    cwd: repo,
    env: {
      ...process.env,
      GIT_AUTHOR_DATE: old.toISOString(),
      GIT_COMMITTER_DATE: old.toISOString(),
    },
    stdio: 'pipe',
  })
}
async function fixture() {
  await file('package.json', '{}', true)
  await file('pnpm-workspace.yaml', 'packages: []', true)
  await file('pkg/package.json', '{}', true)
  await file('java/build.gradle.kts', '', true)
  await file('src/main.ts', 'export {}', true)
  await file('.gitignore', 'node_modules/\nbuild/\ndist/\n', true)
  git('init', '-q')
  git('add', '.')
  git('commit', '-qm', 'init')
  await file('node_modules/dep/package.json')
  await file('pkg/node_modules/dep/package.json')
  await file('java/build/output', '1234')
}

it('groups a workspace, skips dependency markers and uses source times, not new builds', async () => {
  await fixture()
  const response = cli('project', 'idle', '--sort', 'size', '--days', '90')
  expect(response.status).toBe(0)
  expect(response.stderr).toBe('')
  expect(JSON.parse(response.stdout).items).toMatchObject([
    {
      path: repo,
      state: 'idle',
      dirty: false,
      bytes: 8,
      sourceMs: old.getTime(),
      commitMs: old.getTime(),
      modules: [{ types: ['gradle'] }, { types: ['node'] }],
    },
  ])
  const preview = JSON.parse(cli('clean', '--idle', '90d', '--dry-run').stdout)
  expect(preview).toMatchObject({
    idle: 1,
    projects: 1,
    candidateBytes: 8,
    processedBytes: 0,
    freedBytes: null,
    cache: null,
  })
  expect(preview.items.map((i: { path: string }) => i.path)).toEqual([
    join(repo, 'node_modules'),
    join(repo, 'java/build'),
    join(repo, 'pkg/node_modules'),
  ])
  await utimes(join(repo, 'src/main.ts'), new Date(), new Date())
  expect((await projects(root, 90)).items[0]?.state).toBe('active')
  expect(JSON.parse(cli('clean').stdout).items).toEqual([])
  await file('src/main.ts', 'uncommitted edit')
  expect(JSON.parse(cli('project', 'list').stdout).items[0]).toMatchObject({
    state: 'dirty',
    candidates: [],
  })
  expect(JSON.parse(cli('project', 'idle').stdout).items).toEqual([])
})

it('does not recommend non-Git projects, tracked output or nested repositories', async () => {
  await fixture()
  await file('dist/kept.ts', 'source', true)
  await file('dist/ignored.txt', 'ignored')
  git('add', '-f', 'dist/kept.ts')
  git('commit', '-qm', 'source')
  await file('node_modules/dep/.git/config')
  await mkdir(join(root, 'other'))
  await writeFile(join(root, 'other/settings.gradle'), '')
  const data = JSON.parse(cli('project', 'list').stdout)
  expect(data.items).toMatchObject([
    { state: 'unknown', candidates: [] },
    { state: 'idle', bytes: 6 },
  ])
  expect(data.items[1].candidates).toHaveLength(2)
})

it('keeps preview and config non-destructive, rejects invalid ages and unattended apply', async () => {
  const config = join(root, 'options.json')
  await writeFile(
    config,
    JSON.stringify({ project: { days: 30, sort: 'size' }, clean: { idle: '15d' } }),
  )
  expect(JSON.parse(cli('project', 'list', '--config', config).stdout).days).toBe(30)
  expect(JSON.parse(cli('clean', '--config', config).stdout).days).toBe(15)
  await writeFile(config, '{"clean":{"apply":"yes"}}')
  for (const args of [
    ['project', 'idle', '--days', '0'],
    ['clean', '--config', config],
    ['clean', '--apply'],
    ['clean', '--idle', '0d'],
    ['clean', '--yes'],
    ['clean', '--cache', 'npm'],
  ]) {
    const r = cli(...args)
    expect(r.status).toBe(1)
    expect(JSON.parse(r.stdout).error).toBeTruthy()
  }
})

async function plan() {
  const p = (await projects(root, 90)).items[0]
  if (p?.state !== 'idle') throw new Error(p?.reason)
  return merge(p.artifacts.map((item) => ({ ...item, sources: ['project'] }))).items
}
it('deduplicates suggestions, counts overlaps once, and protects shared stores', async () => {
  await fixture()
  const [item] = await plan()
  if (!item) throw new Error()
  const child = { ...item, path: join(item.path, 'sub') }
  const result = merge([child, item, { ...item, sources: ['other'] }])
  expect(result.items[1]?.sources).toEqual(['project', 'other'])
  expect(result.candidateBytes).toBe(item.bytes)
  expect(conflicting(result.items)).toBe(true)
  expect(conflicting([child])).toBe(false)
  expect(merge(result.items, { path: child.path } as Cache).items).toEqual([])
  await expect(executePlan(root, 90, result.items)).rejects.toThrow(/Overlapping/)
})

it('skips replaced targets and reports partial failures without falling back to deletion', async () => {
  await fixture()
  const selected = await plan()
  await rename(join(repo, 'node_modules'), join(root, 'previous'))
  await file('node_modules/dep/package.json')
  const move = vi.fn(async (_root: string, items: Candidate[], permanent: boolean) => {
    expect(permanent).toBe(false)
    expect(items).toHaveLength(2)
    return {
      completed: items.slice(0, 1),
      errors: [{ path: items[1]?.path ?? '', message: 'trash unavailable' }],
    }
  })
  const result = await executePlan(root, 90, selected, move)
  expect(result.errors).toMatchObject([
    { path: join(repo, 'node_modules') },
    { message: 'trash unavailable' },
  ])
  expect(result.processedBytes).toBe(4)
  expect(result.freedBytes).toBeNull()
  expect(await readFile(join(repo, 'node_modules/dep/package.json'), 'utf8')).toBe('{}')
})
it('performs zero moves on refusal or if the project became dirty', async () => {
  await fixture()
  const selected = await plan()
  const move = vi.fn()
  await executePlan(root, 90, [], move)
  await file('src/changed.txt')
  expect((await executePlan(root, 90, selected, move)).errors).toHaveLength(3)
  expect(move).not.toHaveBeenCalled()
})

it('skips a changed descendant even with the same size and restored mtime', async () => {
  await fixture()
  const selected = await plan()
  await file('node_modules/dep/package.json', '[]', true)
  const move = vi.fn()
  const result = await executePlan(root, 90, selected.slice(0, 1), move)
  expect(result.errors).toHaveLength(1)
  expect(move).not.toHaveBeenCalled()
})

it('honors interactive refusal, reports each outcome and returns 1 on partial failure', async () => {
  await fixture()
  vi.spyOn(cache, 'requireTerminal').mockImplementation(() => {})
  const output = vi.spyOn(console, 'log').mockImplementation(() => {})
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
  confirm.mockResolvedValueOnce(false).mockResolvedValueOnce(true)
  trash.mockImplementation(async (path: string) => {
    if (path === join(repo, 'java/build')) throw new Error('Cannot move build')
    await rename(path, join(root, path === join(repo, 'node_modules') ? 'trash1' : 'trash2'))
  })
  expect(await unified(root, { apply: true })).toBe(0)
  expect(trash).not.toHaveBeenCalled()
  expect(await unified(root, { apply: true })).toBe(1)
  expect(trash).toHaveBeenCalledTimes(3)
  expect(output).toHaveBeenCalledWith('trashed', JSON.stringify(join(repo, 'node_modules')))
  expect(output).toHaveBeenCalledWith('failed', JSON.stringify(join(repo, 'java/build')))
  expect(output).toHaveBeenCalledWith('Processed', '4 B', '· Freed space unknown')
  expect(errors).toHaveBeenCalledWith(expect.stringContaining('Cannot move build'))
  expect(await readFile(join(repo, 'java/build/output'), 'utf8')).toBe('1234')
})

it('requires a separate confirmation for an explicitly requested shared store', async () => {
  await fixture()
  vi.spyOn(cache, 'requireTerminal').mockImplementation(() => {})
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(cache, 'inspect').mockResolvedValue({
    tool: 'pnpm',
    state: 'available',
    operation: 'pnpm store prune',
    path: join(root, 'store'),
    version: '11.0.0',
    bytes: 5,
    reason: '',
    source: 'test',
  })
  const maintain = vi.spyOn(cache, 'prune').mockRejectedValue(new Error('Unexpected maintenance'))
  confirm.mockReset().mockResolvedValue(false)
  expect(await unified(root, { apply: true, cache: 'pnpm' })).toBe(0)
  expect(confirm).toHaveBeenCalledTimes(2)
  expect(confirm).toHaveBeenLastCalledWith(
    expect.objectContaining({
      default: false,
      message: expect.stringContaining('Shared across projects'),
    }),
  )
  expect(maintain).not.toHaveBeenCalled()
})

const interactive = { interactive: true, sort: 'size', idleOnly: false }
it('prints a Chinese summary without prompting on a pipe, and preserves JSON', async () => {
  await fixture()
  await file('dist/kept.ts', 'source', true)
  git('add', '-f', 'dist/kept.ts')
  git('commit', '-qm', 'tracked output')
  const text = spawnSync(process.execPath, [bin, 'project', repo, '--days', '60'], {
    encoding: 'utf8',
    cwd: root,
  })
  expect(text.status).toBe(0)
  expect(text.stdout).toContain('依赖和构建产物 14 B')
  expect(text.stdout).toContain('可清理产物 8 B')
  expect(text.stdout).toContain('闲置阈值 60 天')
  expect(text.stdout).toContain('最近活动')
  expect(text.stderr).toBe('')
  expect(JSON.parse(cli('project', repo).stdout)).toEqual(
    JSON.parse(cli('project', 'list', repo).stdout),
  )
})

it('filters idle projects, shows evidence, and applies a session-only threshold', async () => {
  await fixture()
  await mkdir(join(root, 'other'))
  await writeFile(join(root, 'other/package.json'), '{}')
  const report = await projects(root, 90)
  const log = vi.spyOn(console, 'log').mockImplementation(() => {})
  const scan = vi.fn((days: number) => projects(root, days))
  select
    .mockResolvedValueOnce('toggle')
    .mockResolvedValueOnce('details')
    .mockResolvedValueOnce('days')
  input.mockResolvedValueOnce('').mockResolvedValueOnce('10000')
  expect(await showProjects(report, interactive, scan)).toBe(0)
  expect(scan).toHaveBeenCalledExactlyOnceWith(10000)
  expect(log).toHaveBeenCalledWith(
    '最近提交',
    expect.any(String),
    ' · 源码修改',
    expect.any(String),
  )
  expect(log).toHaveBeenCalledWith('  子模块', 'java', 'Gradle')
  expect(log).toHaveBeenCalledWith('没有符合当前阈值的闲置项目。')
  expect(select.mock.calls.at(-1)?.[0].choices).toContainEqual({
    name: '退出项目分析',
    value: 'back',
  })
})

it('does not move anything if the user declines or the selected project changes', async () => {
  await fixture()
  vi.spyOn(console, 'log').mockImplementation(() => {})
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  const data = await projects(root, 90)
  const scan = vi.fn((days: number) => projects(root, days))
  select.mockResolvedValueOnce('clean').mockResolvedValueOnce('clean')
  confirm.mockResolvedValueOnce(false).mockImplementationOnce(async () => {
    expect(trash).not.toHaveBeenCalled()
    await file('src/new.ts')
    return true
  })
  expect(await showProjects(data, interactive, scan)).toBe(1)
  expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ default: false }))
  expect(trash).not.toHaveBeenCalled()
  expect(error).toHaveBeenCalledTimes(3)
  expect(scan).toHaveBeenCalledOnce()
})

it('only trashes reviewed artifacts from selected idle projects and refreshes totals', async () => {
  await fixture()
  const first = repo
  repo = join(root, 'second')
  await fixture()
  const data = await projects(root, 90)
  const log = vi.spyOn(console, 'log').mockImplementation(() => {})
  const scan = vi.fn((days: number) => projects(root, days))
  select.mockResolvedValueOnce('clean')
  checkbox.mockImplementationOnce(async ({ choices }) => [choices[0].value])
  confirm.mockResolvedValueOnce(true)
  let id = 0
  trash.mockImplementation(async (path: string) => rename(path, join(root, `saved-${id++}`)))
  expect(await showProjects(data, interactive, scan)).toBe(0)
  expect(trash).toHaveBeenCalledTimes(3)
  expect(scan).toHaveBeenCalledOnce()
  expect(await readFile(join(first, 'src/main.ts'), 'utf8')).toBe('export {}')
  expect(await readFile(join(repo, 'java/build/output'), 'utf8')).toBe('1234')
  expect(log).toHaveBeenCalledWith(expect.stringContaining('可清理产物 8 B'))
})

it('previews and refreshes a session clean plan without reusing declined approvals', async () => {
  await fixture()
  const { planView } = await import('../src/cleanup-view.js')
  const { folder } = await import('../src/navigation.js')
  const current = await folder(repo)
  const log = vi.spyOn(console, 'log').mockImplementation(() => {})
  select.mockResolvedValueOnce('review').mockResolvedValueOnce('review').mockResolvedValue('switch')
  confirm.mockResolvedValueOnce(false).mockImplementationOnce(async () => {
    expect(trash).not.toHaveBeenCalled()
    await file('src/new-code.ts')
    return true
  })
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const session = { base: await folder(root), current, next: 'actions' as const }
  await planView(session)
  expect(session.next).toBe('switch')
  expect(confirm).toHaveBeenCalledTimes(2)
  expect(trash).not.toHaveBeenCalled()
  expect(log).toHaveBeenCalledWith(expect.stringContaining('预览 · 0 个候选目录'))
  expect(log).toHaveBeenCalledWith('跳过', '.', expect.stringContaining('未提交'))
})
