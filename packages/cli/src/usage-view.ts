import { relative } from 'node:path'
import { input, select } from '@inquirer/prompts'
import { config, type DuSettings, positive } from './config.js'
import { analyze } from './du.js'
import { progress, size } from './format.js'
import {
  checkFolder,
  checkSession,
  display,
  type Folder,
  folder,
  navigate,
  navigation,
  type Session,
} from './navigation.js'
import { parseSize } from './options.js'

function valid(value: string, parse: (text: string) => number) {
  try {
    parse(value)
    return true
  } catch {
    return '请输入有效的值'
  }
}

async function filters(flags: Partial<DuSettings>) {
  const depth = await input({
    message: '显示层数',
    default: String(flags.depth ?? 1),
    validate: (value) => valid(value, positive),
  })
  const top = await input({
    message: '显示前几项（0 表示不限）',
    default: String(flags.top === Number.MAX_SAFE_INTEGER ? 0 : (flags.top ?? 0)),
    validate: (value) => value === '0' || valid(value, positive),
  })
  const minSize = await input({
    message: '最小大小（如 100MB）',
    default: flags.minSize ?? '0B',
    validate: (value) => valid(value, parseSize),
  })
  return {
    depth: positive(depth),
    top: top === '0' ? Number.MAX_SAFE_INTEGER : positive(top),
    minSize,
  }
}

export async function usageView(session: Session) {
  const history: Folder[] = []
  let flags = (await config('du')).du ?? {}
  while (true) {
    await checkSession(session)
    const root = session.current.path
    const scanning = progress('正在统计目录', !!process.stderr.isTTY)
    const report = await analyze(root, flags, scanning).finally(() => scanning())
    await checkSession(session)
    console.log('\n磁盘占用 ·', JSON.stringify(root))
    console.log(
      `逻辑大小 ${size(report.bytes)} · 显示 ${report.items.length} / ${report.matched} 个目录 · 深度 ${flags.depth ?? 1} · 最小 ${flags.minSize ?? '0B'}`,
    )
    for (const error of report.errors) console.error('读取不完整', JSON.stringify(error))
    if (!report.items.length) console.log('没有符合条件的子目录。')
    let offset = 0
    const limit = Math.max(3, Math.min(10, (process.stdout.rows || 24) - 14))
    while (true) {
      const choices = report.items.slice(offset, offset + limit).map((row) => ({
        value: row.path,
        name: `${size(row.bytes).padStart(11)}  ${row.percent.toFixed(1).padStart(5)}%  ${display(relative(root, row.path))}${row.complete ? '' : '（不完整）'}`,
      }))
      const action = await select({
        message: `按大小和占比排列 · 选择目录继续分析${report.items.length > limit ? `（第 ${offset + 1}–${offset + choices.length} 项）` : ''}`,
        pageSize: limit + 9,
        choices: [
          ...choices,
          ...(offset + limit < report.items.length ? [{ name: '下一页', value: 'next' }] : []),
          ...(offset ? [{ name: '上一页', value: 'prev' }] : []),
          ...(history.length ? [{ name: '返回上一级排行', value: 'up' }] : []),
          { name: '调整显示范围', value: 'filters' },
          { name: '重新扫描', value: 'refresh' },
          ...navigation,
        ],
      })
      if (navigate(session, action)) return
      if (action === 'next' || action === 'prev') {
        offset += action === 'next' ? limit : -limit
        continue
      }
      if (action === 'filters') flags = await filters(flags)
      else if (action === 'up') {
        const parent = history.pop()
        if (parent) {
          await checkFolder(parent)
          session.current = parent
        }
      } else if (action !== 'refresh') {
        await checkSession(session)
        const child = await folder(action, session.current)
        history.push(session.current)
        session.current = child
      }
      break
    }
  }
}
