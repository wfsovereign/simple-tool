import { relative } from 'node:path'
import { config, type DuSettings } from './config.js'
import { progress, size } from './format.js'
import { parseSize } from './options.js'
import { resolveDirectory } from './safety.js'
import { type Progress, walk } from './walk.js'

interface Flags extends Partial<DuSettings> {
  json?: boolean
  config?: string
}

interface Row {
  path: string
  depth: number
  bytes: number
  complete: boolean
}

export async function analyze(input: string, flags: Flags, onVisit?: Progress) {
  const defaults = (await config('du', flags.config)).du
  const depth = flags.depth ?? defaults?.depth ?? 1
  const top = flags.top ?? defaults?.top
  const minimum = parseSize(flags.minSize ?? defaults?.minSize ?? '0B')
  const rows: Row[] = []
  const root = await resolveDirectory(input)
  const summary = await walk(root, {
    rootMode: 'measure',
    progress: onVisit,
    finish(dir) {
      if (!dir.depth || dir.depth > depth || dir.bytes < minimum) return
      rows.push({ path: dir.path, bytes: dir.bytes, depth: dir.depth, complete: dir.complete })
    },
  })
  rows.sort((a, b) => b.bytes - a.bytes || a.path.localeCompare(b.path))
  const items = rows.slice(0, top).map((row) => ({
    ...row,
    percent: summary.bytes ? Number(((100 * row.bytes) / summary.bytes).toFixed(2)) : 0,
  }))
  return { schemaVersion: 1, ...summary, matched: rows.length, items }
}

export async function du(input: string, flags: Flags) {
  const scanning = progress('Scanning directories', !flags.json && !!process.stderr.isTTY)
  const report = await analyze(input, flags, scanning).finally(() => scanning())
  if (flags.json) {
    console.log(JSON.stringify(report))
  } else {
    const { root, bytes, complete, items, matched, visited, errors } = report
    console.log(JSON.stringify(root), '·', size(bytes), 'logical', complete ? '' : '(partial)')
    console.log('       Size    Share   Directory')
    for (const item of items) {
      const share = `${item.percent.toFixed(1)}%`.padStart(7)
      const name = JSON.stringify(relative(root, item.path))
      console.log(
        size(item.bytes).padStart(11),
        ' ',
        share,
        ' ',
        name,
        item.complete ? '' : '(partial)',
      )
    }
    console.log(
      'Showing',
      items.length,
      'of',
      matched,
      '· Visited',
      visited,
      '· Errors',
      errors.length,
    )
    for (const error of errors) console.error('Scan failed:', JSON.stringify(error))
  }
  return report.complete ? 0 : 1
}
