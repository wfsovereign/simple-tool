import { relative } from 'node:path'
import { input, select } from '@inquirer/prompts'
import {
  executePlan,
  executeReviewed,
  idleDays,
  merge,
  reviewPlan,
  type Suggestion,
  suggestions,
} from './clean.js'
import { config, positive } from './config.js'
import { label, progress, size } from './format.js'
import { checkSession, display, navigate, navigation, type Session } from './navigation.js'
import { exclusions, names, parseOptions, settings } from './options.js'
import { projects } from './project.js'
import { explain } from './project-view.js'
import { scanRoot } from './safety.js'
import { scan } from './scanner.js'

type Rules = Awaited<ReturnType<typeof settings>>

async function editRules(rules: Rules) {
  const target = await input({
    message: '目标目录名（逗号分隔）',
    default: rules.target,
    validate: (value) => {
      try {
        names(value, true)
        return true
      } catch {
        return '请填写目录名，不支持路径和通配符'
      }
    },
  })
  const defaults = [...exclusions(names(target, true), rules.exclude)]
  const exclude = await input({
    message: '排除目录名（输入 / 清空）',
    default: defaults.join(',') || '/',
    validate: (value) => {
      try {
        if (value !== '/') names(value)
        return true
      } catch {
        return '请填写目录名'
      }
    },
  })
  const minSize = await input({
    message: '最小大小（如 100MB）',
    default: rules.minSize,
    validate: (value) => {
      try {
        parseOptions({ ...rules, minSize: value })
        return true
      } catch {
        return '请输入有效的大小'
      }
    },
  })
  const olderThan = await input({
    message: '最短未修改时间（如 30d，0d 不限）',
    default: rules.olderThan,
    validate: (value) => {
      try {
        parseOptions({ ...rules, olderThan: value })
        return true
      } catch {
        return '请使用 h、d 或 w'
      }
    },
  })
  // Keep built-in exclusions implicit so a later explicit target can override them.
  const automatic = rules.exclude === undefined && exclude === defaults.join(',')
  return {
    ...rules,
    target,
    exclude: automatic ? undefined : exclude === '/' ? '' : exclude,
    minSize,
    olderThan,
  }
}

interface Preview {
  items: Suggestion[]
  candidateBytes: number
  execute: (selected: Suggestion[]) => ReturnType<typeof executeReviewed>
}

async function review(session: Session, preview: Preview) {
  await checkSession(session)
  const selected = await reviewPlan(preview.items, true)
  if (!selected.length) {
    console.log('已取消，未移动任何目录。')
    return false
  }
  console.log('正在重新扫描并复核…')
  const result = await preview.execute(selected)
  const requested = new Set(selected)
  const done = new Set(result.completed.map((i) => i.path))
  for (const item of preview.items) {
    console.log(
      !requested.has(item) ? '跳过' : done.has(item.path) ? '已移入回收站' : '未处理',
      JSON.stringify(item.path),
    )
  }
  for (const error of result.errors) console.error('复核或清理失败', JSON.stringify(error))
  console.log(
    `已处理 ${size(result.processedBytes)} · 跳过 ${preview.items.length - selected.length} 项 · 失败 ${selected.length - done.size} 项。移入回收站不等于已释放空间。`,
  )
  return true
}

async function cleanupView(
  session: Session,
  title: string,
  editLabel: string,
  edit: () => Promise<void>,
  preview: () => Promise<Preview>,
) {
  const root = session.current.path
  while (true) {
    await checkSession(session)
    console.log(`\n${title}`, '·', JSON.stringify(root))
    const plan = await preview()
    await checkSession(session)
    console.log(`预览 · ${plan.items.length} 个候选目录 · ${size(plan.candidateBytes)}`)
    for (const item of plan.items) console.log(label(root, item))
    while (true) {
      const action = await select({
        message: '选择下一步',
        choices: [
          { name: editLabel, value: 'edit' },
          { name: '勾选目录并复核', value: 'review', disabled: plan.items.length === 0 },
          { name: '重新扫描', value: 'refresh' },
          ...navigation,
        ],
      })
      if (navigate(session, action)) return
      if (action === 'edit') await edit()
      if (action === 'review' && !(await review(session, plan))) continue
      break
    }
  }
}

export async function directoryView(session: Session) {
  let rules = await settings({})
  const root = session.current.path
  return cleanupView(
    session,
    '按名称清理目录',
    '修改目标、排除规则和筛选条件',
    async () => {
      rules = await editRules(rules)
    },
    async () => {
      const options = parseOptions(rules)
      console.log(
        '目标',
        JSON.stringify([...options.targets]),
        '· 排除',
        JSON.stringify([...options.excludes]),
      )
      console.log('按名称匹配整个目录，不检查项目是否闲置。请核对目录内的文件。')
      const scanning = progress('正在查找目录', !!process.stderr.isTTY)
      const result = await scan(root, options, scanning).finally(() => scanning())
      console.log(
        `最小 ${rules.minSize} · 未修改 ${rules.olderThan} · 已过滤 ${result.filtered} 项`,
      )
      for (const error of result.errors) console.error('读取不完整', JSON.stringify(error))
      const plan = merge(result.candidates.map((item) => ({ ...item, sources: ['dd'] })))
      return {
        ...plan,
        execute: (selected) => executeReviewed(root, selected, () => scan(root, options), session),
      }
    },
  )
}

export async function planView(session: Session) {
  const root = await scanRoot(session.current.path)
  let days = idleDays((await config('clean')).clean?.idle ?? '90d')
  return cleanupView(
    session,
    '统一清理计划',
    '调整闲置天数',
    async () => {
      const value = await input({
        message: '闲置天数',
        default: String(days),
        validate: (text) => {
          try {
            positive(text)
            return true
          } catch {
            return '请输入正整数'
          }
        },
      })
      days = positive(value)
    },
    async () => {
      const scanning = progress('正在分析项目', !!process.stderr.isTTY)
      const report = await projects(root, days, scanning).finally(() => scanning())
      const { idle, plan } = suggestions(report)
      console.log(
        `共 ${report.items.length} 个项目 · 闲置 ${days} 天以上 ${idle.length} 个 · 不包含共享缓存`,
      )
      for (const p of report.items) {
        if (!p.artifacts.length)
          console.log(
            '跳过',
            display(relative(root, p.path) || '.'),
            p.state === 'idle' ? '无符合条件的可重建目录' : explain(p, days),
          )
      }
      for (const error of report.errors) console.error('读取不完整', JSON.stringify(error))
      return {
        ...plan,
        execute: (selected) => executePlan(root, days, selected, undefined, session),
      }
    },
  )
}
