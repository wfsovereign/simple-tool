import type { Options } from './options.js'
import { type Measured, scanRoot } from './safety.js'
import { type Progress, walk } from './walk.js'

export async function scan(input: string, options: Options, progress?: Progress) {
  const root = await scanRoot(input)
  const candidates: Measured[] = []
  let filtered = 0
  const { visited, errors } = await walk(root, {
    rootMode: 'search',
    progress,
    discover(name) {
      if (options.excludes.has(name)) return 'skip'
      if (options.targets.has(name)) return 'measure'
      return name.startsWith('.') ? 'skip' : 'search'
    },
    finish({ path, stat, bytes, mtimeMs, latestChangeNs, complete, measurementRoot }) {
      if (!measurementRoot || !complete) return
      if (bytes < options.minBytes || mtimeMs > options.cutoff) {
        filtered++
        return
      }
      const { dev, ino, ctimeNs } = stat
      candidates.push({ path, bytes, mtimeMs, latestChangeNs, dev, ino, ctimeNs })
    },
  })
  candidates.sort((a, b) => {
    if (options.sort === 'size' && a.bytes !== b.bytes) return b.bytes - a.bytes
    if (options.sort === 'mtime' && a.mtimeMs !== b.mtimeMs) return a.mtimeMs - b.mtimeMs
    return a.path.localeCompare(b.path)
  })
  return { root, visited, candidates, errors, filtered }
}
