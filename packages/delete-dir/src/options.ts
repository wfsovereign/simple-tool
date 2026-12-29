import { readFile } from 'node:fs/promises'

export interface Flags {
  target?: string
  exclude?: string
  minSize?: string
  olderThan?: string
  sort?: string
  config?: string
  dryRun?: boolean
  json?: boolean
  yes?: boolean
  permanent?: boolean
}

const defaults = {
  target: 'node_modules',
  exclude: '.git,.idea,.gradle,coverage,test,tests,src,dist',
  sort: 'size',
  minSize: '0B',
  olderThan: '0d',
}

export async function settings(flags: Flags) {
  const merged = { ...defaults }
  let explicitExclude = flags.exclude !== undefined
  if (flags.config !== undefined) {
    const config = JSON.parse(await readFile(flags.config, 'utf8'))
    if (!config || typeof config !== 'object' || Array.isArray(config)) {
      throw new Error('Expected a JSON object in --config')
    }
    for (const [key, value] of Object.entries(config)) {
      if (!Object.hasOwn(defaults, key) || typeof value !== 'string') {
        throw new Error(`Unknown or invalid config option: ${key}`)
      }
      merged[key as keyof typeof defaults] = value
      if (key === 'exclude') explicitExclude = true
    }
  }
  for (const key of Object.keys(defaults) as (keyof typeof defaults)[]) {
    merged[key] = flags[key] ?? merged[key]
  }
  if (!explicitExclude) {
    const excludes = names(merged.exclude)
    for (const name of names(merged.target, true)) excludes.delete(name)
    merged.exclude = [...excludes].join(',')
  }
  return merged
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

export function parseOptions(input: typeof defaults, now = Date.now()) {
  if (!['size', 'mtime', 'name'].includes(input.sort)) throw new Error('Invalid --sort')
  const targets = names(input.target, true)
  const excludes = names(input.exclude)
  const age = quantity(input.olderThan, { H: 3600000, D: 86400000, W: 604800000 })
  const minBytes = quantity(input.minSize, {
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
  return { targets, excludes, minBytes, cutoff: age ? now - age : Infinity, sort: input.sort }
}

export type Options = ReturnType<typeof parseOptions>
