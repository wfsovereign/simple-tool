import { basename, relative, sep } from 'node:path'
import { styleText } from 'node:util'
import { positive } from './config.js'
import { size, total } from './format.js'
import { checkSession, navigate, navigation, type Session } from './navigation.js'
import type { Project, ProjectReport } from './project.js'
import { scanRoot } from './safety.js'

const labels = { idle: '闲置', dirty: '有改动', active: '活跃', unknown: '未知' }
const colors = { idle: 'cyan', dirty: 'yellow', active: 'green', unknown: 'gray' } as const
const types: Record<string, string> = {
  git: 'Git',
  node: 'Node.js',
  pnpm: 'pnpm',
  gradle: 'Gradle',
}
const day = 86400000

function name(root: string, path: string) {
  const label = relative(root, path) || basename(path) || path
  return JSON.stringify(label.split(sep).join('/')).slice(1, -1)
}

function age(p: Project, now: number) {
  const last = Math.max(p.commitMs ?? 0, p.sourceMs ?? 0)
  if (!last) return '     —    '
  if (last > now) return '  未来日期'
  const days = Math.floor((now - last) / day)
  return days ? `${String(days).padStart(5)} 天前` : '      今天'
}

export function explain(p: Project, days: number) {
  if (p.state === 'dirty') return '有未提交的改动，不建议清理。'
  if (p.state === 'active') return `最近 ${days} 天内有提交或源码更新，不建议清理。`
  if (p.state === 'idle') return `工作区干净，提交和源码修改均已超过 ${days} 天。`
  switch (p.reason) {
    case 'No Git metadata':
      return '未发现 Git 仓库，无法核实工作区状态。'
    case 'No commit date':
      return '缺少可用的 Git 提交时间。'
    case 'No source timestamps':
      return '没有可用的源码修改时间。'
    case 'Incomplete scan':
      return '读取不完整，无法核实项目活动。'
    default:
      return `无法核实 Git 状态。${JSON.stringify(p.reason)}`
  }
}

function details(p: Project, days: number) {
  const date = (time: number | null) =>
    time === null ? '未知' : new Date(time).toLocaleString('zh-CN', { hour12: false })
  const stack = (tags: string[]) => tags.map((tag) => types[tag] ?? tag).join(' · ')
  console.log(styleText('bold', '\n项目详情'), JSON.stringify(p.path))
  console.log(stack(p.types), ' · ', labels[p.state], ' · ', explain(p, days))
  console.log('最近提交', date(p.commitMs), ' · 源码修改', date(p.sourceMs))
  for (const mod of p.modules) console.log('  子模块', name(p.path, mod.path), stack(mod.types))
  console.log(`依赖和构建产物 ${size(p.bytes)} · 可清理 ${size(total(p.artifacts))}`)
  const eligible = new Set(p.artifacts.map((item) => item.path))
  for (const item of p.outputs)
    console.log(
      size(item.bytes).padStart(11),
      eligible.has(item.path) ? ' 可清理 ' : ' 保留   ',
      name(p.path, item.path),
    )
  if (!p.outputs.length) console.log('未识别到依赖或构建产物。')
  else if (p.state === 'idle' && p.artifacts.length < p.outputs.length)
    console.log('保留未被 Git 整体忽略或包含已跟踪文件的目录。')
}

function summary(data: ProjectReport) {
  const idle = data.items.filter((p) => p.state === 'idle')
  const eligible = idle.filter((p) => p.artifacts.length)
  const bytes = data.items.reduce((sum, p) => sum + p.bytes, 0)
  const candidateBytes = eligible.reduce((sum, p) => sum + total(p.artifacts), 0)
  console.log(styleText('bold', '\n项目空间分析'), '·', JSON.stringify(data.root))
  console.log(
    `共 ${data.items.length} 个项目 · 依赖和构建产物 ${size(bytes)} · 闲置阈值 ${data.days} 天`,
  )
  console.log(
    `闲置 ${idle.length} 个 · 可清理产物 ${size(candidateBytes)}（来自 ${eligible.length} 个项目）`,
  )
  for (const error of data.errors) console.error('扫描不完整', JSON.stringify(error))
}

function table(root: string, rows: Project[], days: number) {
  if (!rows.length) {
    console.log('没有符合当前阈值的闲置项目。')
    return
  }
  const narrow = (process.stdout.columns || 80) < 62
  if (!narrow) console.log('\n状态     最近活动    产物占用      可清理  项目')
  const now = Date.now()
  for (const p of rows) {
    const status = styleText(colors[p.state], labels[p.state])
    const activity = age(p, now)
    const bytes = size(p.bytes)
    const trash = p.artifacts.length ? size(total(p.artifacts)) : '—'
    const project = name(root, p.path)
    if (narrow) {
      console.log(status, project)
      console.log(`  ${activity.trim()} · 产物 ${bytes} · 可清理 ${trash}`)
    } else {
      console.log(
        status + (p.state === 'dirty' ? '' : '  '),
        activity,
        bytes.padStart(11),
        trash.padStart(11),
        '',
        project,
      )
    }
  }
  if (rows.length === 1 && rows[0]) console.log(explain(rows[0], days))
  else if (rows.some((p) => p.state === 'dirty' || p.state === 'unknown'))
    console.log('有改动或缺少活动证据的项目不参与清理。')
}

async function pickDetails(data: ProjectReport, visible: Project[]) {
  const { select, input } = await import('@inquirer/prompts')
  const item =
    visible.length === 1
      ? visible[0]
      : await select({
          message: '查看哪个项目？',
          choices: [
            ...visible.map((p) => ({
              name: `${name(data.root, p.path)}  ·  ${labels[p.state]}  ·  ${size(p.bytes)}`,
              value: p,
            })),
            { name: '返回', value: null },
          ],
        })
  if (item) {
    details(item, data.days)
    await input({ message: '按回车返回项目列表' })
  }
}

async function cleanup(data: ProjectReport, eligible: Project[], session?: Session) {
  const { checkbox, confirm } = await import('@inquirer/prompts')
  const { executePlan, merge } = await import('./clean.js')
  if (session) await checkSession(session)
  const root = await scanRoot(data.root).catch(() => null)
  if (!root) {
    console.log('当前扫描根目录受保护或无法访问，请从具体的项目目录重新运行。')
    return
  }
  const selected = await checkbox({
    message: '选择闲置项目（空格勾选，回车复核，留空返回）',
    choices: eligible.map((p) => ({
      name: `${name(root, p.path)}  ·  ${p.artifacts.length} 个目录  ·  ${size(total(p.artifacts))}`,
      value: p,
    })),
  })
  if (!selected.length) return
  const plan = merge(
    selected.flatMap((p) => p.artifacts.map((item) => ({ ...item, sources: [p.path] }))),
  )
  console.log('仅将以下目录移入回收站，保留项目和源码。请确认目录中没有手工保存的文件。')
  for (const item of plan.items)
    console.log(size(item.bytes).padStart(11), JSON.stringify(item.path))
  if (
    !(await confirm({
      message: `将 ${plan.items.length} 个目录（${size(plan.candidateBytes)}）移入回收站？`,
      default: false,
    }))
  ) {
    console.log('已取消，未移动任何目录。')
    return
  }
  console.log('正在复核项目状态和目录变化…')
  if (session) await checkSession(session)
  const result = await executePlan(root, data.days, plan.items, undefined, session)
  for (const item of result.completed) console.log('已移入回收站', JSON.stringify(item.path))
  for (const error of result.errors) console.error('未处理', JSON.stringify(error))
  console.log(
    `已移入回收站 ${result.completed.length} 个目录，共 ${size(result.processedBytes)}。清空回收站后才可能释放空间。`,
  )
  return result
}

interface ViewOptions {
  sort: string
  idleOnly: boolean
  interactive: boolean
  session?: Session
}

export async function showProjects(
  data: ProjectReport,
  options: ViewOptions,
  scan: (days: number) => Promise<ProjectReport>,
) {
  let idleOnly = options.idleOnly
  let offset = 0
  let failed = false
  const limit = options.interactive
    ? Math.max(3, Math.min(12, (process.stdout.rows || 24) - 15))
    : Infinity
  while (true) {
    const all = [...data.items].sort(
      (a, b) => (options.sort === 'size' && b.bytes - a.bytes) || a.path.localeCompare(b.path),
    )
    const visible = idleOnly ? all.filter((p) => p.state === 'idle') : all
    const eligible = visible.filter((p) => p.state === 'idle' && p.artifacts.length)
    summary(data)
    if (!all.length) {
      console.log('未发现 Git、Node.js 或 Gradle 项目。请从项目所在目录运行 space project。')
      if (options.session) {
        const { select } = await import('@inquirer/prompts')
        navigate(options.session, await select({ message: '项目空间分析', choices: navigation }))
      }
      return failed || data.errors.length ? 1 : 0
    }
    const rows = visible.slice(offset, offset + limit)
    table(data.root, rows, data.days)
    if (!options.interactive) return data.errors.length ? 1 : 0
    if (visible.length > limit)
      console.log(`第 ${offset + 1}–${offset + rows.length} 项，共 ${visible.length} 项`)
    const { select, input } = await import('@inquirer/prompts')
    const action = await select({
      message: idleOnly ? '闲置项目' : '全部项目',
      pageSize: 9,
      choices: [
        ...(offset + limit < visible.length ? [{ name: '下一页', value: 'next' }] : []),
        ...(offset ? [{ name: '上一页', value: 'prev' }] : []),
        { name: idleOnly ? '查看全部项目' : '查看闲置项目', value: 'toggle' },
        ...(visible.length
          ? [
              {
                name: visible.length > limit ? '查看本页项目详情' : '查看项目详情',
                value: 'details',
              },
            ]
          : []),
        {
          name: '选择项目清理',
          value: 'clean',
          disabled: eligible.length === 0 ? '暂无可清理的目录' : false,
        },
        { name: '修改闲置天数', value: 'days' },
        { name: '重新扫描', value: 'refresh' },
        ...(options.session ? navigation : [{ name: '退出项目分析', value: 'back' }]),
      ],
    })
    if (action === 'back' || (options.session && navigate(options.session, action)))
      return failed || data.errors.length ? 1 : 0
    if (action === 'next' || action === 'prev') {
      offset += action === 'next' ? limit : -limit
      continue
    }
    if (action === 'details') {
      await pickDetails(data, rows)
      continue
    }
    if (action === 'toggle') idleOnly = !idleOnly
    else if (action === 'days') {
      const text = await input({
        message: '多少天没有活动算闲置？（仅本次会话）',
        default: String(data.days),
        validate: (value) => {
          try {
            positive(value.trim())
            return true
          } catch {
            return '请输入正整数'
          }
        },
      })
      const days = positive(text.trim())
      if (days !== data.days) data = await scan(days)
    } else if (action === 'clean') {
      const result = await cleanup(data, eligible, options.session)
      if (!result) continue
      if (result.errors.length) failed = true
      data = await scan(data.days)
    } else if (action === 'refresh') data = await scan(data.days)
    offset = 0
  }
}
