import { readdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import {
  createPrompt,
  isBackspaceKey,
  isDownKey,
  isEnterKey,
  isUpKey,
  useKeypress,
  useState,
} from '@inquirer/core'
import { input } from '@inquirer/prompts'
import { checkFolder, display, type Folder, folder, reportProblem } from './navigation.js'

const byName = new Intl.Collator('zh-CN', { numeric: true })
type Entry = { name: string; value: string }
const pick = createPrompt<
  string,
  { title: string; choices: Entry[]; focus: number; canGoUp: boolean }
>(({ title, choices, focus, canGoUp }, done) => {
  const [active, setActive] = useState(focus)
  useKeypress((key) => {
    if ('sequence' in key && key.sequence === '/') return done('filter')
    if ('sequence' in key && key.sequence === '.') return done('hidden')
    if ((key.name === 'left' || isBackspaceKey(key)) && canGoUp) return done('parent')
    if (isUpKey(key)) setActive((active + choices.length - 1) % choices.length)
    if (isDownKey(key)) setActive((active + 1) % choices.length)
    const current = choices[active]
    if (current && isEnterKey(key)) done(current.value)
  })
  // Only render the visible window, even with thousands of siblings.
  const limit = Math.max(3, Math.min(12, (process.stdout.rows || 24) - 6))
  const start = Math.max(0, Math.min(active - Math.floor(limit / 2), choices.length - limit))
  const page = choices
    .slice(start, start + limit)
    .map((item, index) => (index + start === active ? '❯ ' : '  ') + item.name)
    .join('\n')
  return [
    title,
    page,
    `${active + 1}/${choices.length}   ↑↓ 选择   回车 确定   ← 上级   / 筛选   . 隐藏目录`,
  ].join('\n')
})

export async function children(current: Folder, hidden: boolean, filter: string) {
  await checkFolder(current)
  const entries = await readdir(current.path, { withFileTypes: true })
  const query = filter.toLowerCase()
  return entries
    .filter(
      (e) =>
        e.isDirectory() &&
        (hidden || !e.name.startsWith('.')) &&
        e.name.toLowerCase().includes(query),
    )
    .map((e) => e.name)
    .sort(byName.compare)
}

export class Browser {
  current: Folder
  private focus = ''
  private filter = ''
  private hidden = false

  constructor(readonly base: Folder) {
    this.current = base
  }

  async parent(child: Folder) {
    this.filter = ''
    this.focus = child.path
    this.current = this.base
    if (child.path === this.base.path) return
    const path = dirname(child.path)
    if (path !== this.base.path) this.current = await folder(path, this.base)
  }

  async browse(): Promise<Folder | 'exit' | 'cache'> {
    while (true) {
      await checkFolder(this.base)
      const here = this.current
      const canGoUp = here.path !== this.base.path
      let names: string[]
      try {
        names = await children(here, this.hidden, this.filter)
      } catch (error) {
        reportProblem(error)
        if (!canGoUp) return 'exit'
        await this.parent(here).catch(() => {})
        continue
      }
      const choices: Entry[] = [
        { name: '使用当前目录', value: 'use' },
        ...(canGoUp ? [{ name: '..  返回上级目录', value: 'parent' }] : []),
        ...names.map((name) => ({ name: `${display(name)}/`, value: join(here.path, name) })),
        { name: this.filter ? '修改筛选（留空清除）' : '按名称筛选', value: 'filter' },
        { name: this.hidden ? '隐藏点目录' : '显示隐藏目录', value: 'hidden' },
        { name: '检查共享缓存    用户级', value: 'cache' },
        { name: '退出 Space', value: 'exit' },
      ]
      const action = await pick({
        title: `Space · 选择目录  ${display(here.path)}\n${names.length} 个子目录${this.filter ? ` · 筛选 ${JSON.stringify(this.filter)}` : ''}`,
        choices,
        canGoUp,
        focus:
          this.focus === 'first' && names.length
            ? canGoUp
              ? 2
              : 1
            : Math.max(
                0,
                choices.findIndex((c) => c.value === this.focus),
              ),
      })
      if (action === 'cache' || action === 'exit') return action
      if (action === 'filter') {
        this.filter = await input({ message: '筛选当前层的目录名（留空清除）' })
        this.focus = this.filter ? 'first' : ''
        continue
      }
      if (action === 'hidden') {
        this.hidden = !this.hidden
        continue
      }
      try {
        await checkFolder(here)
        if (action === 'use') return here
        if (action === 'parent') await this.parent(here)
        else {
          this.current = await folder(action, this.base)
          this.filter = ''
          this.focus = ''
        }
      } catch (error) {
        reportProblem(error)
      }
    }
  }
}
