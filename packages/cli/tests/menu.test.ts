import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { run } from '../src/cli.js'

const { select, du, project } = vi.hoisted(() => ({
  select: vi.fn(),
  du: vi.fn(),
  project: vi.fn(),
}))
vi.mock('@inquirer/prompts', () => ({ select }))
vi.mock('../src/du.js', () => ({ du }))
vi.mock('../src/project.js', () => ({ project }))

beforeEach(() => {
  const stdin = Object.create(process.stdin, { isTTY: { value: true } })
  const stdout = Object.create(process.stdout, { isTTY: { value: true } })
  vi.spyOn(process, 'stdin', 'get').mockReturnValue(stdin)
  vi.spyOn(process, 'stdout', 'get').mockReturnValue(stdout)
  vi.spyOn(console, 'log').mockImplementation(() => {})
  select.mockResolvedValue('exit')
  du.mockResolvedValue(0)
  project.mockResolvedValue(0)
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.resetAllMocks()
})

it('returns to the menu after analysis and supports repeated and nested actions', async () => {
  select.mockResolvedValueOnce('du').mockResolvedValueOnce('project').mockResolvedValueOnce('du')
  expect(await run([])).toBe(0)
  expect(select).toHaveBeenCalledTimes(4)
  expect(du).toHaveBeenCalledTimes(2)
  expect(project).toHaveBeenCalledWith('.', 'overview', {}, true)
})

it('keeps the session open after an action error', async () => {
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  select.mockResolvedValueOnce('du').mockResolvedValueOnce('project')
  du.mockRejectedValueOnce(new Error('Scan failed'))
  expect(await run([])).toBe(0)
  expect(error).toHaveBeenCalledWith('space:', '"Scan failed"')
  expect(project).toHaveBeenCalledTimes(1)
})

it('ends the session on Ctrl+C in the menu or a command prompt', async () => {
  const interrupt = Object.assign(new Error('Cancelled'), { name: 'ExitPromptError' })
  select.mockRejectedValueOnce(interrupt)
  expect(await run([])).toBe(130)
  select.mockResolvedValueOnce('du')
  du.mockRejectedValueOnce(interrupt)
  expect(await run([])).toBe(130)
  expect(select).toHaveBeenCalledTimes(2)
})

it('runs explicit commands only once even in an interactive terminal', async () => {
  du.mockResolvedValueOnce(1)
  expect(await run(['du', '--json'])).toBe(1)
  expect(du).toHaveBeenCalledWith('.', { json: true })
  expect(select).not.toHaveBeenCalled()
})
