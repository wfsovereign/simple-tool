import type { BigIntStats, Dirent } from 'node:fs'
import { lstat, opendir } from 'node:fs/promises'
import { join } from 'node:path'

export interface Failure {
  path: string
  message: string
}

export function failure(path: string, error: unknown): Failure {
  return { path, message: error instanceof Error ? error.message : String(error) }
}

export interface Directory {
  path: string
  depth: number
  stat: BigIntStats
  bytes: number
  mtimeMs: number
  latestChangeNs: bigint
  complete: boolean
  measurementRoot: boolean
}

export type Progress = (count: number, path: string) => void
type Mode = 'skip' | 'search' | 'measure'

interface WalkOptions {
  rootMode: 'search' | 'measure'
  discover?: (name: string) => Mode
  entry?: (parent: string, entry: Dirent, measuring: boolean) => void
  searchFile?: (parent: string, path: string, stat: BigIntStats) => void
  finish: (directory: Directory) => void
  progress?: Progress
}

// Search skips ordinary files unless a file observer is provided. Once measurement starts, every descendant
// contributes to its parent, regardless of discovery rules or display depth.
export async function walk(root: string, options: WalkOptions) {
  const rootStat = await lstat(root, { bigint: true })
  if (!rootStat.isDirectory()) throw new Error('Scan root changed')
  const errors: Failure[] = []
  let visited = 0
  // One traversal runs inline. The other 15 slots are shared by all levels.
  let available = 15

  async function visit(
    path: string,
    stat: BigIntStats,
    depth: number,
    mode: Mode,
    measurementRoot: boolean,
  ): Promise<Directory> {
    const dir: Directory = {
      path,
      depth,
      stat,
      measurementRoot,
      bytes: 0,
      mtimeMs: Number(stat.mtimeMs),
      latestChangeNs: stat.ctimeNs,
      complete: true,
    }
    visited++
    options.progress?.(visited, path)

    function recordError(at: string, error: unknown) {
      dir.complete = false
      errors.push(failure(at, error))
    }

    async function inspect(childPath: string, next: Mode, directory: boolean) {
      try {
        const info = await lstat(childPath, { bigint: true })
        if (info.dev !== rootStat.dev) throw new Error('Skipping another filesystem')
        if (directory ? !info.isDirectory() : !info.isFile()) {
          throw new Error('Entry changed during scan')
        }
        if (!directory) {
          if (mode === 'search') options.searchFile?.(path, childPath, info)
          if (info.ctimeNs > dir.latestChangeNs) dir.latestChangeNs = info.ctimeNs
          dir.bytes += Number(info.size)
          dir.mtimeMs = Math.max(dir.mtimeMs, Number(info.mtimeMs))
          return
        }
        const child = await visit(
          childPath,
          info,
          depth + 1,
          next,
          mode === 'search' && next === 'measure',
        )
        if (child.latestChangeNs > dir.latestChangeNs) dir.latestChangeNs = child.latestChangeNs
        dir.bytes += child.bytes
        dir.mtimeMs = Math.max(dir.mtimeMs, child.mtimeMs)
        if (!child.complete) dir.complete = false
      } catch (error) {
        recordError(childPath, error)
      }
    }

    const pending = new Set<Promise<void>>()
    try {
      const entries = await opendir(path, { bufferSize: 128 })
      for await (const entry of entries) {
        options.entry?.(path, entry, mode === 'measure')
        const directory = entry.isDirectory()
        if (!directory && ((!options.searchFile && mode !== 'measure') || !entry.isFile())) continue
        const next =
          mode === 'measure'
            ? 'measure'
            : directory
              ? (options.discover?.(entry.name) ?? 'search')
              : 'search'
        if (next === 'skip') continue
        const childPath = join(path, entry.name)
        // Never queue an entire directory or wait on a slot held by an ancestor.
        if (available === 0) {
          await inspect(childPath, next, directory)
        } else {
          available--
          const task = inspect(childPath, next, directory).finally(() => {
            pending.delete(task)
            available++
          })
          pending.add(task)
        }
      }
    } catch (error) {
      recordError(path, error)
    }
    await Promise.all(pending)
    options.finish(dir)
    return dir
  }

  const summary = await visit(root, rootStat, 0, options.rootMode, false)
  return { root, bytes: summary.bytes, complete: summary.complete, visited, errors }
}
