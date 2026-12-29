import { lstat, readdir } from 'node:fs/promises'
import { basename, join } from 'node:path'
import type { Options } from './options.js'
import { type Candidate, scanRoot } from './safety.js'

export interface Failure {
  path: string
  message: string
}

export function failure(path: string, error: unknown): Failure {
  return { path, message: error instanceof Error ? error.message : String(error) }
}

type Task = { path: string; owner?: Candidate }

// A single bounded queue covers both discovery and measurement. Nested targets
// belong to their outer target and never become independent cleanup candidates.
export async function scan(
  input: string,
  options: Options,
  progress?: (count: number, path: string) => void,
) {
  const root = await scanRoot(input)
  const device = (await lstat(root, { bigint: true })).dev
  const pending: Task[] = [{ path: root }]
  const found: Candidate[] = []
  const incomplete = new Set<Candidate>()
  const errors: Failure[] = []
  let visited = 0

  async function visit({ path, owner }: Task) {
    if (owner && incomplete.has(owner)) return
    try {
      const stat = await lstat(path, { bigint: true })
      if (stat.isSymbolicLink()) return
      if (stat.dev !== device) throw new Error('Skipping another filesystem')
      if (owner) {
        owner.mtimeMs = Math.max(owner.mtimeMs, Number(stat.mtimeMs))
        if (stat.isFile()) owner.bytes += Number(stat.size)
      }
      if (!stat.isDirectory()) return
      if (!owner && path !== root && options.targets.has(basename(path))) {
        owner = {
          path,
          bytes: 0,
          mtimeMs: Number(stat.mtimeMs),
          dev: stat.dev,
          ino: stat.ino,
          ctimeNs: stat.ctimeNs,
        }
        found.push(owner)
      }
      progress?.(++visited, path)
      const entries = await readdir(path, { withFileTypes: true })
      for (const entry of entries) {
        if (entry.isSymbolicLink()) continue
        if (!owner) {
          if (!entry.isDirectory() || options.excludes.has(entry.name)) continue
          if (entry.name.startsWith('.') && !options.targets.has(entry.name)) continue
        }
        pending.push({ path: join(path, entry.name), owner })
      }
    } catch (error) {
      if (owner) incomplete.add(owner)
      errors.push(failure(path, error))
    }
  }

  while (pending.length) await Promise.all(pending.splice(-16).map(visit))
  const candidates = found.filter(
    (c) => !incomplete.has(c) && c.bytes >= options.minBytes && c.mtimeMs <= options.cutoff,
  )
  candidates.sort((a, b) => {
    if (options.sort === 'size' && a.bytes !== b.bytes) return b.bytes - a.bytes
    if (options.sort === 'mtime' && a.mtimeMs !== b.mtimeMs) return a.mtimeMs - b.mtimeMs
    return a.path.localeCompare(b.path)
  })
  return {
    root,
    visited,
    candidates,
    errors,
    filtered: found.length - incomplete.size - candidates.length,
  }
}
