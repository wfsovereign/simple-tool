import { config, type DdSettings } from './config.js'

export interface Flags extends Partial<DdSettings> {
  config?: string
  dryRun?: boolean
  json?: boolean
  yes?: boolean
  permanent?: boolean
}

export async function settings(flags: Flags) {
  const { dd } = await config('dd', flags.config)
  return {
    target: flags.target ?? dd?.target ?? 'node_modules',
    exclude: flags.exclude ?? dd?.exclude,
    sort: flags.sort ?? dd?.sort ?? 'size',
    minSize: flags.minSize ?? dd?.minSize ?? '0B',
    olderThan: flags.olderThan ?? dd?.olderThan ?? '0d',
  }
}

// Only built-in exclusions yield to the requested targets.
export function exclusions(targets: Set<string>, explicit?: string) {
  if (explicit !== undefined) return names(explicit)
  const defaults = names('.git,.idea,.gradle,coverage,test,tests,src,dist')
  for (const name of targets) defaults.delete(name)
  return defaults
}

export function names(text: string, target = false) {
  const result = new Set(
    text
      .split(',')
      .map((name) => name.trim())
      .filter(Boolean),
  )
  if (target && !result.size) throw new Error('At least one target name is required')
  for (const name of result) {
    if (
      name === '.' ||
      name === '..' ||
      /[\\/:*?"<>|\p{Cc}]/u.test(name) ||
      (target && /^\.(git|svn|hg)$/i.test(name))
    ) {
      throw new Error(`Invalid directory name: ${JSON.stringify(name)}`)
    }
  }
  return result
}

function quantity(value: string, units: Record<string, number>) {
  const match = /^(\d+(?:\.\d+)?)\s*([a-z]*)$/i.exec(value.trim())
  const factor = match && units[match[2]?.toUpperCase() ?? '']
  if (!match || !factor || Number(match[1]) * factor > Number.MAX_SAFE_INTEGER) {
    throw new Error(`Invalid quantity: ${value}`)
  }
  return Number(match[1]) * factor
}

export function parseOptions(input: Awaited<ReturnType<typeof settings>>, now = Date.now()) {
  if (!['size', 'mtime', 'name'].includes(input.sort)) throw new Error('Invalid --sort')
  const targets = names(input.target, true)
  const excludes = exclusions(targets, input.exclude)
  const age = quantity(input.olderThan, { H: 3600000, D: 86400000, W: 604800000 })
  const minBytes = parseSize(input.minSize)
  return { targets, excludes, minBytes, cutoff: age ? now - age : Infinity, sort: input.sort }
}

export type Options = ReturnType<typeof parseOptions>

export function parseSize(size: string) {
  return quantity(size, {
    '': 1,
    B: 1,
    KB: 1e3,
    MB: 1e6,
    GB: 1e9,
    TB: 1e12,
    KIB: 1024,
    MIB: 1024 ** 2,
    GIB: 1024 ** 3,
    TIB: 1024 ** 4,
  })
}
