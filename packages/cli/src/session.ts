import { realpath } from 'node:fs/promises'
import { select } from '@inquirer/prompts'
import { Browser } from './browser.js'
import {
  checkSession,
  display,
  folder,
  navigate,
  navigation,
  reportProblem,
  type Session,
} from './navigation.js'

const operations = [
  { name: '分析磁盘占用    du', value: 'du' },
  { name: '项目空间分析    project', value: 'project' },
  { name: '按名称清理目录  dd', value: 'dd' },
  { name: '预览清理计划    clean', value: 'clean' },
]

async function runPage(session: Session, action: string) {
  await checkSession(session)
  switch (action) {
    case 'du':
      return (await import('./usage-view.js')).usageView(session)
    case 'project':
      return (await import('./project.js')).project(session.current.path, 'overview', {}, session)
    case 'dd':
      return (await import('./cleanup-view.js')).directoryView(session)
    case 'clean':
      return (await import('./cleanup-view.js')).planView(session)
  }
}

export async function startSession(root = process.cwd()) {
  const base = await folder(await realpath(root))
  const browser = new Browser(base)
  let last = 'du'
  while (true) {
    const selected = await browser.browse()
    if (selected === 'exit') return 0
    if (selected === 'cache') {
      try {
        if ((await (await import('./cache-view.js')).cacheView()) === 'exit') return 0
      } catch (error) {
        reportProblem(error)
      }
      continue
    }
    const session: Session = { base, current: selected, next: 'actions' }
    while (session.next === 'actions') {
      const action = await select({
        message: `选择操作 · ${display(session.current.path)}`,
        choices: [...operations, ...navigation.slice(1)],
        default: last,
      })
      if (navigate(session, action)) break
      last = action
      try {
        await runPage(session, action)
      } catch (error) {
        reportProblem(error)
        try {
          await checkSession(session)
        } catch {
          session.next = 'switch'
        }
      }
    }
    if (session.next === 'exit') return 0
    try {
      await browser.parent(session.current)
    } catch (error) {
      reportProblem(error)
    }
  }
}
