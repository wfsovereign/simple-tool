import { relative } from 'node:path'
import {
  createPrompt,
  isDownKey,
  isEnterKey,
  isSpaceKey,
  isUpKey,
  useKeypress,
  usePagination,
  useState,
} from '@inquirer/core'
import { confirm, input } from '@inquirer/prompts'
import { names } from './options.js'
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

export async function askNames(target: string, exclude: string) {
  const requested = await input({ message: 'Directory names (comma separated)', default: target })
  const defaults = names(exclude)
  for (const name of names(requested, true)) defaults.delete(name)
  const ignored = await input({
    message: 'Exclude during discovery',
    default: [...defaults].join(','),
  })
  return { target: requested, exclude: ignored }
}

const select = createPrompt<Candidate[], { root: string; items: Candidate[] }>(
  ({ root, items }, done) => {
    const [active, setActive] = useState(0)
    const [checked, setChecked] = useState(new Set<Candidate>())
    useKeypress((key) => {
      if (isEnterKey(key)) return done(items.filter((item) => checked.has(item)))
      if (isUpKey(key)) setActive((active + items.length - 1) % items.length)
      if (isDownKey(key)) setActive((active + 1) % items.length)
      if (key.name === 'a') setChecked(new Set(checked.size === items.length ? [] : items))
      const current = items[active]
      if (current && isSpaceKey(key)) {
        const next = new Set(checked)
        if (next.has(current)) next.delete(current)
        else next.add(current)
        setChecked(next)
      }
    })
    const page = usePagination({
      items,
      active,
      pageSize: 10,
      renderItem: ({ item, isActive }) =>
        (isActive ? '> ' : '  ') + (checked.has(item) ? '[x] ' : '[ ] ') + label(root, item),
    })
    return [
      '↑↓ Move   Space Toggle   A All/none   Enter Review',
      page,
      `Selected ${checked.size}/${items.length} · ${size(total([...checked]))}`,
    ].join('\n')
  },
)

export async function review(root: string, items: Candidate[], permanent: boolean) {
  if (!items.length) return []
  const selected = await select({ root, items })
  if (!selected.length) return []
  for (const item of selected) console.log(JSON.stringify(item.path))
  const action = permanent ? 'Permanently DELETE' : 'Move to trash'
  const approved = await confirm({
    message: `${action} ${selected.length} ${selected.length === 1 ? 'directory' : 'directories'} (${size(total(selected))})?`,
    default: false,
  })
  return approved ? selected : []
}
