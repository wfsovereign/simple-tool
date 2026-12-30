import { execFile } from 'node:child_process'
import { lstat, readFile, realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { delimiter, dirname, isAbsolute, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { size } from './format.js'
import { scanRoot } from './safety.js'
import { walk } from './walk.js'

export const tools = ['npm', 'pnpm', 'gradle'] as const
export type Tool = (typeof tools)[number]
export type Run = (tool: Tool, args: string[]) => Promise<string>
const execute = promisify(execFile)
const run: Run = async (tool, args) => {
  // Windows npm installs .cmd wrappers. Resolve their JS entry points without a shell.
  let executable: string = tool
  if (process.platform === 'win32') {
    for (const dir of (process.env.PATH ?? '').split(delimiter)) {
      if (!isAbsolute(dir)) continue
      const native = join(dir, `${tool}.exe`)
      if ((await optionalStat(native))?.isFile()) {
        executable = native
        break
      }
      const entry = join(
        dir,
        'node_modules',
        tool,
        'bin',
        tool === 'npm' ? 'npm-cli.js' : 'pnpm.cjs',
      )
      if ((await optionalStat(entry))?.isFile()) {
        executable = process.execPath
        args = [entry, ...args]
        break
      }
    }
  }
  const { stdout } = await execute(executable, args, {
    cwd: homedir(),
    timeout: args.includes('prune') ? 300000 : 10000,
    env: {
      ...process.env,
      COREPACK_ENABLE_NETWORK: '0',
      COREPACK_ENABLE_PROJECT_SPEC: '0',
      npm_config_update_notifier: 'false',
      npm_config_logs_max: '0',
    },
  })
  return stdout.trim()
}

export interface Cache {
  tool: Tool
  path: string | null
  source: string
  version: string | null
  state: 'available' | 'missing' | 'unknown' | 'busy' | 'error'
  reason: string
  bytes: number | null
  operation: string | null
  identity?: string
}
export const warning =
  'Shared across projects. pnpm store prune removes unreferenced packages and clears shared metadata without trash. Future installs may require downloading packages again.'

async function optionalStat(path: string) {
  return lstat(path, { bigint: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error
  })
}

async function npmLocation() {
  const env = process.env
  const override = env.npm_config_cache || env.NPM_CONFIG_CACHE
  if (override) return { path: override, source: 'npm_config_cache' }
  const file = env.npm_config_userconfig || env.NPM_CONFIG_USERCONFIG || join(homedir(), '.npmrc')
  if (await optionalStat(file)) {
    const raw = await readFile(file, 'utf8')
    const value = [...raw.matchAll(/^[ \t]*cache[ \t]*=[ \t]*(.*)$/gim)].at(-1)?.[1]?.trim()
    if (value)
      return {
        path: value
          .replace(/^["']|["']$/g, '')
          .replace(/^~\//, `${homedir()}/`)
          .replace(/\$\{(HOME|USERPROFILE)\}/g, (match, key) => env[key] ?? match),
        source: file,
      }
  }
  return {
    path:
      process.platform === 'win32'
        ? join(env.LOCALAPPDATA || homedir(), 'npm-cache')
        : join(homedir(), '.npm'),
    source: 'npm default',
  }
}

async function pnpmLocation(version: string, command: Run) {
  const major = Number(version.split('.')[0])
  if (![9, 10, 11].includes(major)) throw new Error('Unsupported pnpm version')
  const configured = await command('pnpm', ['config', 'get', 'store-dir'])
  const env = process.env
  const platform =
    process.platform === 'darwin'
      ? join(homedir(), 'Library', 'pnpm')
      : process.platform === 'win32'
        ? join(env.LOCALAPPDATA || homedir(), 'pnpm')
        : join(homedir(), '.local', 'share', 'pnpm')
  const base = env.PNPM_HOME || (env.XDG_DATA_HOME ? join(env.XDG_DATA_HOME, 'pnpm') : platform)
  const custom = configured && configured !== 'undefined' && configured !== 'null'
  return {
    path: join(custom ? configured : join(base, 'store'), major === 9 ? 'v3' : `v${major}`),
    source: custom
      ? 'pnpm config store-dir'
      : env.PNPM_HOME
        ? 'PNPM_HOME'
        : env.XDG_DATA_HOME
          ? 'XDG_DATA_HOME'
          : 'pnpm default',
  }
}

export async function inspect(tool: Tool, command: Run = run, measure = true): Promise<Cache> {
  const item: Cache = {
    tool,
    path: null,
    source: 'unknown',
    version: null,
    state: 'unknown',
    reason: '',
    bytes: null,
    operation: null,
  }
  try {
    if (tool === 'gradle') {
      Object.assign(item, {
        path: join(process.env.GRADLE_USER_HOME || join(homedir(), '.gradle'), 'caches'),
        source: process.env.GRADLE_USER_HOME ? 'GRADLE_USER_HOME' : 'Gradle default',
      })
    } else {
      if (tool === 'npm') Object.assign(item, await npmLocation())
      item.version = await command(tool, ['--version'])
      if (!/^\d+\.\d+\.\d+$/.test(item.version)) throw new Error('Unknown tool version')
      if (tool === 'pnpm') Object.assign(item, await pnpmLocation(item.version, command))
    }
    const path = item.path
    if (!path || !isAbsolute(path) || /[\r\n$]/.test(path))
      throw new Error('Cannot resolve cache location')
    const stat = await optionalStat(path)
    if (!stat) return { ...item, state: 'missing', reason: 'Cache directory not found' }
    if (!stat.isDirectory()) throw new Error('Not a non-link cache directory')
    item.path = await scanRoot(path)
    item.identity = [stat.dev, stat.ino, stat.ctimeNs].join(':')
    if (tool === 'pnpm') {
      const files = await optionalStat(join(path, 'files'))
      const index = await optionalStat(join(path, 'index'))
      const db = await optionalStat(join(path, 'index.db'))
      if (
        !files?.isDirectory() ||
        !(item.version?.startsWith('11.') ? db?.isFile() : index?.isDirectory())
      )
        throw new Error('Unrecognized pnpm store layout')
      for (const marker of [
        'lock',
        'store.lock',
        '.lock',
        'server/server.json',
        'index.db-journal',
        'index.db-wal',
      ]) {
        if (await optionalStat(join(path, marker)))
          return { ...item, state: 'busy', reason: `Store may be in use: ${marker}` }
      }
    } else if (tool === 'npm' && !(await optionalStat(join(path, '_cacache')))?.isDirectory())
      throw new Error('Missing npm _cacache')
    else if (tool === 'gradle' && !(await optionalStat(join(path, 'modules-2')))?.isDirectory())
      throw new Error('Missing Gradle modules-2')
    if (measure) {
      const data = await walk(item.path, { rootMode: 'measure', finish: () => {} })
      item.bytes = data.bytes
      if (!data.complete)
        return { ...item, state: 'error', reason: data.errors[0]?.message ?? 'Incomplete scan' }
    }
    item.state = 'available'
    if (tool === 'pnpm') item.operation = 'pnpm store prune'
    else item.reason = 'Read-only. No scoped prune operation supported'
  } catch (error) {
    item.reason = error instanceof Error ? error.message : String(error)
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') item.state = 'missing'
  }
  return item
}

export async function prune(item: Cache, command: Run = run) {
  const result = { path: item.path, freedBytes: null }
  try {
    if (!item.operation || !item.path || item.tool !== 'pnpm')
      throw new Error(item.reason || 'Unsupported operation')
    const current = await inspect('pnpm', command, false)
    if (
      !current.operation ||
      current.path !== item.path ||
      item.version !== current.version ||
      item.identity !== current.identity
    )
      throw new Error(current.reason || 'Store changed since preview')
    const store = `--store-dir=${dirname(item.path)}`
    const actual = await command('pnpm', ['store', 'path'])
    if (
      !isAbsolute(actual) ||
      !(await optionalStat(resolve(actual)))?.isDirectory() ||
      (await realpath(actual)) !== item.path
    )
      throw new Error('Unexpected pnpm store path')
    await command('pnpm', ['store', 'prune', store, '--no-force'])
    return { ...result, status: 'pruned', exitCode: 0, message: '' }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    return {
      ...result,
      status: 'failed',
      exitCode: typeof code === 'number' ? code : null,
      message: error instanceof Error ? error.message : String(error),
    }
  }
}

export function requireTerminal(flags: { apply?: boolean; dryRun?: boolean; json?: boolean }) {
  if (flags.apply && (flags.dryRun || flags.json || !process.stdin.isTTY || !process.stdout.isTTY))
    throw new Error('--apply requires an interactive terminal without --json or --dry-run')
}

export async function approveCache(item: Cache) {
  const { confirm } = await import('@inquirer/prompts')
  return confirm({
    message: `${warning} Run pnpm store prune for ${JSON.stringify(item.path)}?`,
    default: false,
  })
}

export async function cache(
  mode: string,
  tool: Tool | undefined,
  flags: { json?: boolean; dryRun?: boolean; apply?: boolean },
) {
  requireTerminal(flags)
  const items = await Promise.all((tool ? [tool] : tools).map((t) => inspect(t)))
  const selected = mode === 'prune' ? items[0] : undefined
  const result =
    flags.apply && selected?.operation && (await approveCache(selected))
      ? await prune(selected)
      : undefined
  if (flags.json)
    console.log(
      JSON.stringify({
        schemaVersion: 1,
        items,
        dryRun: true,
        warning: tool && tool !== 'pnpm' ? undefined : warning,
        freedBytes: null,
      }),
    )
  else {
    for (const item of items)
      console.log(
        item.tool,
        item.version ?? '',
        item.state,
        item.bytes === null ? '-' : size(item.bytes),
        JSON.stringify(item.path),
        JSON.stringify(item.source),
        JSON.stringify(item.reason || item.operation),
      )
    if (selected?.operation)
      console.log(
        warning,
        flags.apply
          ? result
            ? JSON.stringify(result)
            : 'Cancelled'
          : 'Preview only. Use --apply to confirm.',
        'Freed space unknown.',
      )
  }
  return (selected && !selected.operation) ||
    result?.status === 'failed' ||
    items.some((i) => i.state === 'error')
    ? 1
    : 0
}
