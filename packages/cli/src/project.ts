import { execFile } from 'node:child_process'
import { basename, dirname, join, relative } from 'node:path'
import { promisify } from 'node:util'
import { config } from './config.js'
import { progress, total } from './format.js'
import { checkSession, type Session } from './navigation.js'
import { inside, type Measured, resolveDirectory } from './safety.js'
import { type Progress, walk } from './walk.js'

const markers = new Map([
  ['.git', 'git'],
  ['package.json', 'node'],
  ['pnpm-workspace.yaml', 'pnpm'],
  ['settings.gradle', 'gradle'],
  ['settings.gradle.kts', 'gradle'],
  ['build.gradle', 'gradle'],
  ['build.gradle.kts', 'gradle'],
])
const outputs = new Set(['node_modules', 'dist', 'build'])
const excluded = new Set([
  '.git',
  '.hg',
  '.svn',
  '.gradle',
  '.pnpm-store',
  '.next',
  '.turbo',
  'coverage',
  'target',
  'vendor',
])
type State = 'idle' | 'active' | 'dirty' | 'unknown'
interface Module {
  path: string
  types: string[]
}
export interface Project extends Module {
  modules: Module[]
  state: State
  reason: string
  commitMs: number | null
  sourceMs: number | null
  dirty: boolean | null
  bytes: number
  outputs: Measured[]
  artifacts: Measured[]
}

const execute = promisify(execFile)
async function git(cwd: string, ...args: string[]) {
  const env = { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' }
  for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR'])
    Reflect.deleteProperty(env, key)
  const { stdout } = await execute(
    'git',
    [
      '-c',
      'core.fsmonitor=false',
      '-c',
      'core.hooksPath=/dev/null',
      '--literal-pathspecs',
      ...args,
    ],
    {
      cwd,
      env,
      timeout: 15000,
      maxBuffer: 16 * 1024 * 1024,
    },
  )
  return stdout
}

async function activity(p: Project, cutoff: number, incomplete: boolean) {
  if (incomplete) {
    p.reason = 'Incomplete scan'
    return
  }
  if (!p.types.includes('git')) return
  try {
    if ((await git(p.path, 'rev-parse', '--show-prefix')).trim()) throw new Error('Not a Git root')
    const status = await git(
      p.path,
      'status',
      '--porcelain=v1',
      '-z',
      '--untracked-files=normal',
      '--ignore-submodules=none',
    )
    p.dirty = status.length > 0
    const stamp = Number(await git(p.path, 'log', '-1', '--format=%ct').catch(() => '')) * 1000
    if (Number.isFinite(stamp) && stamp > 0) p.commitMs = stamp
    if (p.dirty) {
      p.state = 'dirty'
      p.reason = 'Uncommitted changes'
      return
    }
    if (!p.commitMs) throw new Error('No commit date')
    if (p.sourceMs === null) {
      p.reason = 'No source timestamps'
      return
    }
    if (Math.max(stamp, p.sourceMs) > cutoff) {
      p.state = 'active'
      p.reason = p.sourceMs > stamp ? 'Recent source change' : 'Recent commit'
      return
    }
    // A clean status alone does not rule out committed build output.
    if (p.outputs.length) {
      const ignored = new Set<string>()
      // Limit command-line size, and require Git to ignore the directory as a whole.
      for (let i = 0; i < p.outputs.length; i += 64) {
        const paths = p.outputs.slice(i, i + 64).map((item) => relative(p.path, item.path))
        const list = await git(
          p.path,
          'ls-files',
          '--others',
          '--ignored',
          '--exclude-standard',
          '--directory',
          '-z',
          '--',
          ...paths,
        )
        for (const dir of list.split('\0')) {
          if (dir.endsWith('/')) ignored.add(join(p.path, dir.slice(0, -1)))
        }
      }
      p.artifacts = p.outputs.filter((item) => ignored.has(item.path))
    }
    p.state = 'idle'
    p.reason = 'Clean worktree, both commit and source predate cutoff'
  } catch (error) {
    p.reason = error instanceof Error ? error.message : String(error)
  }
}

export async function projects(input: string, days: number, onVisit?: Progress) {
  const root = await resolveDirectory(input)
  const cutoff = Date.now() - days * 86400000
  const found = new Map<string, Set<string>>()
  const times = new Map<string, number>()
  const generated = new Map<string, Measured>()
  const protectedTrees = new Set<string>()
  const summary = await walk(root, {
    rootMode: 'search',
    progress: onVisit,
    discover: (name) => (excluded.has(name) ? 'skip' : outputs.has(name) ? 'measure' : 'search'),
    entry(parent, entry, measuring) {
      if (measuring) {
        if (
          ['.git', '.hg', '.svn', '.pnpm-store', '_cacache', 'modules-2', 'index.db'].includes(
            entry.name,
          )
        )
          protectedTrees.add(parent)
        return
      }
      const type = markers.get(entry.name)
      if (!type || !(entry.isFile() || (type === 'git' && entry.isDirectory()))) return
      const types = found.get(parent) ?? new Set<string>()
      types.add(type)
      found.set(parent, types)
    },
    searchFile(parent, path, stat) {
      if (['.git', '.DS_Store', 'Thumbs.db'].includes(basename(path))) return
      times.set(parent, Math.max(times.get(parent) ?? 0, Number(stat.mtimeMs)))
    },
    finish({ path, stat, bytes, mtimeMs, latestChangeNs, measurementRoot, complete }) {
      if (!measurementRoot || !complete) return
      const { dev, ino, ctimeNs } = stat
      generated.set(path, { path, bytes, mtimeMs, latestChangeNs, dev, ino, ctimeNs })
    },
  })
  const groups = new Map<string, Project>()
  function owner(path: string) {
    for (let dir = path; ; dir = dirname(dir)) {
      const group = groups.get(dir)
      if (group || dir === root || dir === dirname(dir)) return group
    }
  }
  // Parents are processed before their modules. Nested Git worktrees stand alone.
  for (const path of [...found.keys()].sort()) {
    const types = [...(found.get(path) ?? [])].sort()
    let group = owner(path)
    if (!group || types.includes('git')) {
      group = {
        path,
        types,
        modules: [],
        state: 'unknown',
        reason: 'No Git metadata',
        commitMs: null,
        sourceMs: null,
        dirty: null,
        bytes: 0,
        outputs: [],
        artifacts: [],
      }
      groups.set(path, group)
    } else group.modules.push({ path, types })
    for (const name of outputs) {
      if (
        name === 'build'
          ? !types.includes('gradle')
          : !types.includes('node') && !types.includes('pnpm')
      )
        continue
      const item = generated.get(join(path, name))
      if (!item || [...protectedTrees].some((dir) => inside(item.path, dir))) continue
      group.outputs.push(item)
    }
  }
  for (const [dir, time] of times) {
    const p = owner(dir)
    if (p) p.sourceMs = Math.max(p.sourceMs ?? 0, time)
  }
  const items = [...groups.values()]
  for (const p of items) {
    await activity(
      p,
      cutoff,
      summary.errors.some((e) => inside(p.path, e.path)),
    )
    p.bytes = total(p.outputs)
  }
  return { root, days, visited: summary.visited, errors: summary.errors, items }
}

export type ProjectReport = Awaited<ReturnType<typeof projects>>

export async function project(
  input: string,
  mode: string,
  flags: { days?: number; sort?: string; json?: boolean; config?: string },
  session?: Session,
) {
  const defaults = (await config('project', flags.config)).project
  const days = flags.days ?? defaults?.days ?? 90
  const sort = flags.sort ?? defaults?.sort ?? (mode === 'overview' ? 'size' : 'name')
  if (!['name', 'size'].includes(sort)) throw new Error('Invalid --sort')
  const scan = async (threshold: number) => {
    if (session) await checkSession(session)
    const scanning = progress('正在扫描目录', !flags.json && !!process.stderr.isTTY)
    return projects(input, threshold, scanning).finally(() => scanning())
  }
  const data = await scan(days)
  if (flags.json) {
    // Preserve the original JSON contract, including eligible bytes for idle projects.
    const items = data.items
      .filter((p) => mode !== 'idle' || p.state === 'idle')
      .map(({ outputs, artifacts, ...p }) => ({
        ...p,
        bytes: p.state === 'idle' ? total(artifacts) : p.bytes,
        candidates: artifacts.map(({ path, bytes }) => ({ path, bytes })),
      }))
    items.sort((a, b) => (sort === 'size' && b.bytes - a.bytes) || a.path.localeCompare(b.path))
    console.log(JSON.stringify({ schemaVersion: 1, ...data, items }))
    return data.errors.length ? 1 : 0
  }
  const { showProjects } = await import('./project-view.js')
  return showProjects(
    data,
    {
      sort,
      idleOnly: mode === 'idle',
      session,
      interactive: mode === 'overview' && !!process.stdin.isTTY && !!process.stdout.isTTY,
    },
    scan,
  )
}
