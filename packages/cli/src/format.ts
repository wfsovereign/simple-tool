import { relative } from 'node:path'
import type { Candidate } from './safety.js'

export function total(items: Candidate[]) {
  return items.reduce((sum, item) => sum + item.bytes, 0)
}

export function size(bytes: number) {
  const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB']
  let index = 0
  let value = bytes
  while (value >= 1000 && index < units.length - 1) {
    index++
    value /= 1000
  }
  return `${value.toFixed(index ? 2 : 0)} ${units[index]}`
}

export function label(root: string, item: Candidate) {
  const date = new Date(item.mtimeMs).toISOString().slice(0, 10)
  return [size(item.bytes).padStart(11), date, JSON.stringify(relative(root, item.path))].join('  ')
}

export function progress(title: string, enabled: boolean) {
  let last = 0
  return (count?: number) => {
    if (!enabled) return
    if (count === undefined) process.stderr.write('\r\x1b[2K')
    else if (Date.now() - last > 120) {
      process.stderr.write(`\r${title} ${count}`)
      last = Date.now()
    }
  }
}
