import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

export interface DdSettings {
  target: string
  exclude: string
  minSize: string
  olderThan: string
  sort: string
}

export interface DuSettings {
  depth: number
  top: number
  minSize: string
}

interface Config {
  dd?: Partial<DdSettings>
  du?: Partial<DuSettings>
  project?: { days?: number; sort?: string }
  clean?: { idle?: string }
}

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

export function positive(value: string) {
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) < 1) {
    throw new Error(`Expected a positive integer, received ${value}`)
  }
  return Number(value)
}

export async function config(command: keyof Config, explicit?: string): Promise<Config> {
  const path =
    explicit ??
    join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'space', 'config.json')
  let text: string
  try {
    text = await readFile(path, 'utf8')
  } catch (error) {
    if (explicit === undefined && (error as NodeJS.ErrnoException).code === 'ENOENT') return {}
    throw error
  }
  const raw: unknown = JSON.parse(text)
  if (!object(raw)) throw new Error('Expected a JSON configuration object')
  // Legacy wf-dd files contain only the keys of the dd section.
  const data =
    explicit !== undefined &&
    command === 'dd' &&
    !['dd', 'du', 'project', 'clean'].some((k) => k in raw)
      ? { dd: raw }
      : raw
  for (const [key, section] of Object.entries(data)) {
    if (!['dd', 'du', 'project', 'clean'].includes(key) || !object(section))
      throw new Error(`Invalid config section: ${key}`)
    for (const [name, value] of Object.entries(section)) {
      if (
        ((key === 'du' && (name === 'top' || name === 'depth')) ||
          (key === 'project' && name === 'days')) &&
        typeof value === 'number'
      ) {
        positive(String(value))
        continue
      }
      const keys =
        key === 'dd'
          ? ['target', 'exclude', 'minSize', 'olderThan', 'sort']
          : key === 'project'
            ? ['sort']
            : key === 'clean'
              ? ['idle']
              : ['minSize']
      if (!keys.includes(name) || typeof value !== 'string')
        throw new Error(`Invalid config option: ${key}.${name}`)
    }
  }
  return data
}
