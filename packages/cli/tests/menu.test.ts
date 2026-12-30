import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { children } from '../src/browser.js'
import * as cache from '../src/cache.js'
import { run } from '../src/cli.js'
import { folder } from '../src/navigation.js'
import { startSession } from '../src/session.js'

const { pick, select, input, confirm, checkbox, trash } = vi.hoisted(() => ({
  pick: vi.fn(),
  select: vi.fn(),
  input: vi.fn(),
  confirm: vi.fn(),
  checkbox: vi.fn(),
  trash: vi.fn(),
}))
vi.mock('@inquirer/core', () => ({ createPrompt: () => pick }))
vi.mock('@inquirer/prompts', () => ({ select, input, confirm, checkbox }))
vi.mock('trash', () => ({ default: trash }))
let root: string
let a: string
let b: string
let log: ReturnType<typeof vi.spyOn>
let error: ReturnType<typeof vi.spyOn>
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'space-session-')))
  vi.stubEnv('XDG_CONFIG_HOME', root)
  a = join(root, 'A 中文')
  b = join(root, 'B')
  for (const dir of [a, b]) {
    await mkdir(join(dir, 'same'), { recursive: true })
    await writeFile(join(dir, 'same/package.json'), '{}')
  }
  vi.spyOn(process, 'stdin', 'get').mockReturnValue(
    Object.create(process.stdin, { isTTY: { value: true } }),
  )
  vi.spyOn(process, 'stdout', 'get').mockReturnValue(
    Object.create(process.stdout, { isTTY: { value: true } }),
  )
  log = vi.spyOn(console, 'log').mockImplementation(() => {})
  error = vi.spyOn(console, 'error').mockImplementation(() => {})
  pick.mockResolvedValue('exit')
  select.mockResolvedValue('exit')
  checkbox.mockImplementation(async ({ choices }) =>
    choices.map((c: { value: unknown }) => c.value),
  )
})
afterEach(async () => {
  vi.restoreAllMocks()
  vi.resetAllMocks()
  vi.unstubAllEnvs()
  await rm(root, { recursive: true, force: true })
})

function browse(...actions: string[]) {
  for (const action of actions) pick.mockResolvedValueOnce(action)
}
function choose(...actions: string[]) {
  for (const action of actions) select.mockResolvedValueOnce(action)
}

it('browses a single level, filters, toggles hidden folders and ignores symlinks', async () => {
  await mkdir(join(root, '.hidden'))
  await symlink(a, join(root, 'alias'), 'junction')
  const base = await folder(root)
  expect(await children(base, false, '')).toEqual([a.slice(root.length + 1), 'B'])
  expect(await children(base, true, 'HID')).toEqual(['.hidden'])
  await expect(folder(join(root, 'alias'), base)).rejects.toThrow()
  await expect(folder(tmpdir(), base)).rejects.toThrow()
  browse('filter', a, 'parent', 'hidden', 'exit')
  input.mockResolvedValueOnce('中文')
  await startSession(root)
  expect(pick.mock.calls[1]?.[0].focus).toBe(1)
  expect(pick.mock.calls[1]?.[0].choices[1].value).toBe(a)
  expect(pick.mock.calls[3]?.[0].choices[pick.mock.calls[3]?.[0].focus].value).toBe(a)
  expect(pick.mock.calls[4]?.[0].choices).toContainEqual({
    name: '.hidden/',
    value: join(root, '.hidden'),
  })
  expect(select).not.toHaveBeenCalled()
})

it('switches from A to B and back, retaining focus but no results or filters', async () => {
  const cwd = process.cwd()
  browse(a, 'use', b, 'use', a, 'use')
  choose('du', 'filters', 'switch', 'project', 'switch', 'du', 'exit')
  input.mockResolvedValueOnce('2').mockResolvedValueOnce('1').mockResolvedValueOnce('1B')
  expect(await startSession(root)).toBe(0)
  expect(process.cwd()).toBe(cwd)
  expect(error).not.toHaveBeenCalled()
  expect(log).toHaveBeenCalledWith(expect.stringContaining('项目空间分析'), '·', JSON.stringify(b))
  expect(log).toHaveBeenCalledWith(expect.stringContaining('深度 2'))
  expect(log.mock.calls.at(-1)?.[0]).toContain('深度 1')
  const back = pick.mock.calls[4]?.[0]
  expect(back.choices[back.focus].value).toBe(b)
})

it('uses the visible path when changing actions after drilling down and back', async () => {
  const child = join(a, 'same')
  browse(a, 'use')
  choose('du', child, 'up', child, 'actions', 'project', 'actions', 'clean', 'switch')
  await startSession(root)
  expect(error).not.toHaveBeenCalled()
  expect(log).toHaveBeenCalledWith(
    expect.stringContaining('项目空间分析'),
    '·',
    JSON.stringify(child),
  )
  expect(log).toHaveBeenCalledWith(
    expect.stringContaining('统一清理计划'),
    '·',
    JSON.stringify(child),
  )
  expect(log).toHaveBeenCalledWith('跳过', '.', expect.stringContaining('Git'))
  expect(pick.mock.calls[2]?.[0].title).toContain(a)
})

it('starts each directory with new rules and never transfers a declined selection', async () => {
  browse(a, 'use', b, 'use')
  choose('dd', 'edit', 'review', 'switch', 'dd', 'exit')
  for (const value of ['same', '/', '0B', '0d']) input.mockResolvedValueOnce(value)
  confirm.mockResolvedValueOnce(false)
  await startSession(root)
  expect(confirm).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ default: false }))
  expect(log).toHaveBeenCalledWith(JSON.stringify(join(a, 'same')))
  expect(log.mock.calls.filter((args: unknown[]) => args[0] === '目标').at(-1)?.[1]).toBe(
    '["node_modules"]',
  )
  expect(trash).not.toHaveBeenCalled()
})

it('detects a replaced target and moves only the unchanged selection to trash', async () => {
  const first = join(a, 'node_modules')
  const second = join(a, 'same/node_modules')
  await mkdir(first)
  await mkdir(second)
  browse(a, 'use')
  choose('dd', 'review', 'exit')
  confirm.mockImplementationOnce(async () => {
    await rename(first, join(root, 'previous'))
    await mkdir(first)
    return true
  })
  trash.mockImplementationOnce(async (path) => rename(path, join(root, 'trash')))
  await startSession(root)
  expect(trash).toHaveBeenCalledExactlyOnceWith(second, { glob: false })
  expect(error).toHaveBeenCalledWith('复核或清理失败', expect.stringContaining('changed'))
  expect(await readFile(join(a, 'same/package.json'), 'utf8')).toBe('{}')
})

it('rejects a renamed scan root and returns to the folder list', async () => {
  await mkdir(join(a, 'node_modules'))
  browse(a, 'use')
  choose('dd', 'review')
  confirm.mockImplementationOnce(async () => {
    await rename(a, join(root, 'old A'))
    await mkdir(a)
    return true
  })
  await startSession(root)
  expect(trash).not.toHaveBeenCalled()
  expect(error).toHaveBeenCalledWith('操作未完成', expect.stringContaining('替换'))
  expect(pick).toHaveBeenCalledTimes(3)
})

it('returns to the same folder after declining shared cache maintenance', async () => {
  vi.spyOn(cache, 'inspect').mockImplementation(async (tool) => ({
    tool,
    path: root,
    source: 'fixture',
    state: 'available',
    version: '11.0.0',
    bytes: 20,
    reason: '',
    operation: tool === 'pnpm' ? 'pnpm store prune' : null,
  }))
  const prune = vi.spyOn(cache, 'prune').mockRejectedValue(new Error('Unexpected maintenance'))
  browse(a, 'cache', 'exit')
  choose('pnpm', 'preview', 'browse')
  confirm.mockResolvedValueOnce(false)
  await startSession(root)
  expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ default: false }))
  expect(prune).not.toHaveBeenCalled()
  expect(pick.mock.calls.at(-1)?.[0].title).toContain(a)
})

it('ends on Ctrl+C and keeps direct commands single-shot', async () => {
  const interrupt = Object.assign(new Error('Cancelled'), { name: 'ExitPromptError' })
  pick.mockRejectedValueOnce(interrupt)
  expect(await run([])).toBe(130)
  expect(await run(['du', a, '--json'])).toBe(0)
  expect(pick).toHaveBeenCalledTimes(1)
  expect(select).not.toHaveBeenCalled()
  expect(JSON.parse(log.mock.calls.at(-1)?.[0]).root).toBe(a)
})

it('filters a large sibling list, handles an empty directory and skips missing choices', async () => {
  const bucket = join(root, 'bucket')
  await mkdir(bucket)
  await Promise.all(Array.from({ length: 128 }, (_, i) => mkdir(join(bucket, `dir${i}`))))
  const level = await folder(bucket)
  expect((await children(level, false, '')).slice(-2)).toEqual(['dir126', 'dir127'])
  expect(await children(level, false, '127')).toEqual(['dir127'])
  const empty = join(bucket, 'dir127')
  browse(bucket, 'filter', empty, 'use', join(bucket, 'missing'), 'exit')
  input.mockResolvedValueOnce('127')
  choose('du', 'switch')
  await startSession(root)
  expect(log).toHaveBeenCalledWith('没有符合条件的子目录。')
  expect(error).toHaveBeenCalledWith('操作未完成', expect.stringContaining('ENOENT'))
  expect(pick.mock.calls.at(-1)?.[0].title).toContain(bucket)
})

it('returns to the same action menu on a failed scan and propagates prompt interrupts', async () => {
  browse(a, 'use')
  const du = await import('../src/du.js')
  vi.spyOn(du, 'analyze').mockRejectedValueOnce(
    Object.assign(new Error('permission denied'), { code: 'EACCES' }),
  )
  choose('du', 'switch')
  await startSession(root)
  expect(error).toHaveBeenCalledWith('操作未完成', expect.stringContaining('permission denied'))
  expect(select.mock.calls[1]?.[0].message).toContain(a)
  browse('use')
  select.mockRejectedValueOnce(Object.assign(new Error('cancel'), { name: 'ExitPromptError' }))
  expect(await run([])).toBe(130)
})
