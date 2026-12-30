import { label, progress, size, total } from './format.js'
import { type Flags, parseOptions, settings } from './options.js'
import { scan } from './scanner.js'

export async function dd(path: string, flags: Flags) {
  const json = !!flags.json
  const preview = !!flags.dryRun || (json && !flags.yes)
  const interactive = !preview && !flags.yes
  if (flags.dryRun && flags.yes) throw new Error('Cannot combine --dry-run with --yes')
  if (interactive && !(process.stdin.isTTY && process.stdout.isTTY)) {
    throw new Error('No interactive terminal. Use --dry-run for a preview or --yes to clean.')
  }
  const input = await settings(flags)
  if (interactive && !flags.target && flags.exclude === undefined && !flags.config) {
    const { askNames } = await import('./prompts.js')
    Object.assign(input, await askNames(input.target, input.exclude))
  }
  const showProgress = !flags.json && !!process.stderr.isTTY
  const scanning = progress('Scanning directories', showProgress)
  const result = await scan(path, parseOptions(input), scanning)
  scanning()
  const { root, candidates } = result
  const bytes = total(candidates)
  if (!flags.json) {
    console.log(JSON.stringify(root), '·', candidates.length, 'matches ·', size(bytes))
    if (preview) for (const item of candidates) console.log(label(root, item))
    for (const error of result.errors) console.error('Scan failed:', JSON.stringify(error))
  }

  const permanent = !!flags.permanent
  const selected = preview
    ? []
    : flags.yes
      ? candidates
      : await (await import('./prompts.js')).review(root, candidates, permanent)
  const cleaning = progress('Processed', showProgress)
  const { completed, errors } = selected.length
    ? await (await import('./cleaner.js')).clean(root, selected, permanent, cleaning)
    : { completed: [], errors: [] }
  cleaning()
  const skipped = candidates.length - selected.length
  const action = permanent ? 'delete' : 'trash'
  if (flags.json) {
    const succeeded = new Set(completed)
    const requested = new Set(selected)
    function status(item: (typeof candidates)[number]) {
      if (preview) return 'preview'
      if (!requested.has(item)) return 'skipped'
      if (!succeeded.has(item)) return 'failed'
      return permanent ? 'deleted' : 'trashed'
    }
    console.log(
      JSON.stringify({
        root,
        action,
        dryRun: preview,
        visited: result.visited,
        filtered: result.filtered,
        matched: candidates.length,
        bytes,
        skipped,
        succeeded: completed.length,
        processedBytes: total(completed),
        failed: errors.length,
        scanErrors: result.errors,
        errors,
        items: candidates.map((item) => ({
          path: item.path,
          bytes: item.bytes,
          mtime: new Date(item.mtimeMs).toISOString(),
          status: status(item),
        })),
      }),
    )
  } else {
    for (const error of errors) console.error('Cleanup failed:', JSON.stringify(error))
    const verb = permanent ? 'Deleted' : 'Trashed'
    console.log(
      preview ? 'Preview only.' : `${verb} ${completed.length} (${size(total(completed))}).`,
      'Skipped',
      skipped,
      '· Filtered',
      result.filtered,
      '· Failed',
      errors.length,
      '· Scan errors',
      result.errors.length,
    )
  }
  return result.errors.length || errors.length ? 1 : 0
}
