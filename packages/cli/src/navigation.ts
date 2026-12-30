import { lstat, realpath } from 'node:fs/promises'
import { inside } from './safety.js'

export interface Folder {
  path: string
  dev: bigint
  ino: bigint
}

export interface Session {
  base: Folder
  current: Folder
  next: 'actions' | 'switch' | 'exit'
}

export const navigation = [
  { name: '在此目录换操作', value: 'actions' },
  { name: '切换目录', value: 'switch' },
  { name: '退出 Space', value: 'exit' },
]

export function navigate(session: Session, action: string) {
  if (action !== 'switch' && action !== 'exit' && action !== 'actions') return false
  session.next = action
  return true
}

export async function folder(path: string, base?: Folder): Promise<Folder> {
  if (base && !inside(base.path, path)) throw new Error('不能离开启动目录')
  const stat = await lstat(path, { bigint: true })
  if (!stat.isDirectory() || (await realpath(path)) !== path)
    throw new Error('目录已被重定向，请重新选择')
  return { path, dev: stat.dev, ino: stat.ino }
}

export async function checkFolder(expected: Folder) {
  const actual = await folder(expected.path)
  if (expected.dev !== actual.dev || expected.ino !== actual.ino)
    throw new Error('目录已被替换，请重新选择')
}

export async function checkSession(session: Session) {
  await checkFolder(session.base)
  if (session.current !== session.base) await checkFolder(session.current)
}

export function reportProblem(error: unknown) {
  if (error instanceof Error && error.name === 'ExitPromptError') throw error
  console.error(
    '操作未完成',
    JSON.stringify(error instanceof Error ? error.message : String(error)),
  )
}

export function display(path: string) {
  return JSON.stringify(path).slice(1, -1)
}
