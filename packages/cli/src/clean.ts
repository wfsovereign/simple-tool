import { dirname } from 'node:path'
import { approveCache, type Cache, inspect, prune, requireTerminal, warning } from './cache.js'
import { config, positive } from './config.js'
import { progress, size, total } from './format.js'
import { checkSession, type Session } from './navigation.js'
import { type ProjectReport, projects } from './project.js'
import { type Candidate, inside, type Measured, scanRoot, verify } from './safety.js'
import { type Failure, failure } from './walk.js'

export interface Suggestion extends Measured {
  sources: string[]
  conflicts: string[]
}
interface Flags {
  json?: boolean
  idle?: string
  config?: string
  cache?: 'pnpm'
  dryRun?: boolean
  apply?: boolean
}

function overlaps(a: string, b: string) {
  return inside(a, b) || inside(b, a)
}

export function merge(items: (Measured & { sources: string[] })[], cache?: Cache) {
  const unique = new Map<string, Suggestion>()
  for (const item of items) {
    if (cache?.path && overlaps(cache.path, item.path)) continue
    const prev = unique.get(item.path)
    if (prev) prev.sources = [...new Set([...prev.sources, ...item.sources])]
    else unique.set(item.path, { ...item, conflicts: [] })
  }
  let candidateBytes = 0
  for (const item of unique.values()) {
    let nested = false
    for (let parent = dirname(item.path); ; parent = dirname(parent)) {
      const other = unique.get(parent)
      if (other) {
        item.conflicts.push(parent)
        other.conflicts.push(item.path)
        nested = true
      }
      if (parent === dirname(parent)) break
    }
    if (!nested) candidateBytes += item.bytes
  }
  return { items: [...unique.values()], candidateBytes }
}

export function conflicting(items: Suggestion[]) {
  const paths = new Set(items.map((i) => i.path))
  return items.some((item) => item.conflicts.some((other) => paths.has(other)))
}

export async function reviewPlan(items: Suggestion[], interactive = false) {
  if (!items.length) return []
  const { checkbox, confirm } = await import('@inquirer/prompts')
  const selected = await checkbox({
    message: interactive
      ? '勾选要移入回收站的目录（空格勾选，留空返回）'
      : 'Select directories to move to trash',
    choices: items.map((item) => ({
      value: item,
      name:
        size(item.bytes) +
        ' ' +
        JSON.stringify(item.path) +
        (item.conflicts.length ? ' (overlap)' : ''),
    })),
    validate: (choices) =>
      conflicting(choices.map((choice) => choice.value))
        ? interactive
          ? '父目录和子目录只能选择一项'
          : 'Select either the parent or its children'
        : true,
  })
  if (!selected.length) return []
  for (const item of selected) console.log(JSON.stringify(item.path))
  return (await confirm({
    message: interactive
      ? `确认将以上 ${selected.length} 个目录（${size(total(selected))}）移入回收站？`
      : `Move ${selected.length} directories (${size(total(selected))}) to trash?`,
    default: false,
  }))
    ? selected
    : []
}

type Move = typeof import('./cleaner.js').clean
export function executePlan(
  root: string,
  days: number,
  selected: Suggestion[],
  move?: Move,
  session?: Session,
) {
  return executeReviewed(
    root,
    selected,
    async () => {
      const fresh = await projects(await scanRoot(root), days)
      return {
        candidates: fresh.items.filter((p) => p.state === 'idle').flatMap((p) => p.artifacts),
        errors: fresh.errors,
      }
    },
    session,
    move,
  )
}

export async function executeReviewed(
  root: string,
  selected: Suggestion[],
  rescan: () => Promise<{ candidates: Measured[]; errors: Failure[] }>,
  session?: Session,
  move?: Move,
) {
  if (session && session.current.path !== root) throw new Error('清理范围已变化，请重新选择目录')
  if (conflicting(selected)) throw new Error('Overlapping directories selected')
  const errors: Failure[] = []
  const completed: Candidate[] = []
  if (selected.length) {
    if (session) await checkSession(session)
    const fresh = await rescan()
    if (session) await checkSession(session)
    errors.push(...fresh.errors)
    const safe = new Map(fresh.candidates.map((item) => [item.path, item]))
    const approved: Candidate[] = []
    for (const item of selected) {
      try {
        await verify(root, item)
        const current = safe.get(item.path)
        if (
          !current ||
          current.latestChangeNs !== item.latestChangeNs ||
          current.bytes !== item.bytes ||
          current.mtimeMs !== item.mtimeMs
        )
          throw new Error('Project or directory changed since preview')
        approved.push(item)
      } catch (error) {
        errors.push(failure(item.path, error))
      }
    }
    if (approved.length) {
      const action = move ?? (await import('./cleaner.js')).clean
      if (session) await checkSession(session)
      const result = await action(root, approved, false)
      completed.push(...result.completed)
      errors.push(...result.errors)
    }
  }
  return { completed, errors, processedBytes: total(completed), freedBytes: null }
}

export function idleDays(age: string) {
  const match = /^(\d+)d$/.exec(age)
  if (!match?.[1]) throw new Error('Expected --idle in days, e.g. 90d')
  return positive(match[1])
}

export function suggestions(data: ProjectReport, cache?: Cache) {
  const idle = data.items.filter((p) => p.state === 'idle')
  const plan = merge(
    idle.flatMap((p) =>
      p.artifacts.map((item) => ({ ...item, sources: [`idle project: ${p.path}`] })),
    ),
    cache,
  )
  return { idle, plan }
}

export async function unified(input: string, flags: Flags) {
  requireTerminal(flags)
  const defaults = (await config('clean', flags.config)).clean
  const age = flags.idle ?? defaults?.idle ?? '90d'
  const days = idleDays(age)
  const root = await scanRoot(input)
  const scanning = progress('Scanning directories', !flags.json && !!process.stderr.isTTY)
  const data = await projects(root, days, scanning).finally(() => scanning())
  const cache = flags.cache ? await inspect(flags.cache) : undefined
  const { idle, plan } = suggestions(data, cache)
  const errors = [...data.errors]
  if (cache && !cache.operation)
    errors.push({ path: cache.path ?? cache.tool, message: cache.reason })
  if (!flags.json) {
    console.log(
      'Idle projects',
      idle.length,
      'of',
      data.items.length,
      '· Trash candidates',
      plan.items.length,
      size(plan.candidateBytes),
    )
    for (const item of plan.items)
      console.log(
        size(item.bytes),
        JSON.stringify(item.path),
        item.conflicts.length ? '(overlap)' : '',
      )
    if (cache?.operation) console.log(JSON.stringify(cache.path), warning)
    if (!flags.apply) console.log('Preview only. Use --apply to select and confirm.')
  }
  const selected = flags.apply ? await reviewPlan(plan.items) : []
  const maintain = flags.apply && cache?.operation && (await approveCache(cache))
  const result = await executePlan(root, days, selected)
  errors.push(...result.errors)
  const maintenance = cache && maintain ? await prune(cache) : undefined
  if (maintenance?.status === 'failed')
    errors.push({ path: maintenance.path ?? 'pnpm', message: maintenance.message })
  const items = plan.items.map(({ path, bytes, sources, conflicts }) => ({
    path,
    bytes,
    sources,
    conflicts,
    action: 'trash',
    status: !flags.apply
      ? 'preview'
      : result.completed.some((i) => i.path === path)
        ? 'trashed'
        : selected.some((i) => i.path === path)
          ? 'failed'
          : 'skipped',
  }))
  if (flags.json)
    console.log(
      JSON.stringify({
        schemaVersion: 1,
        root,
        days,
        dryRun: true,
        projects: data.items.length,
        idle: idle.length,
        candidateBytes: plan.candidateBytes,
        processedBytes: result.processedBytes,
        freedBytes: result.freedBytes,
        cache: cache ? { ...cache, warning } : null,
        items,
        errors,
      }),
    )
  else {
    if (flags.apply) {
      for (const item of items) console.log(item.status, JSON.stringify(item.path))
      if (maintenance) console.log(JSON.stringify(maintenance))
    }
    for (const error of errors) console.error(JSON.stringify(error))
    console.log('Processed', size(result.processedBytes), '· Freed space unknown')
  }
  return errors.length ? 1 : 0
}
