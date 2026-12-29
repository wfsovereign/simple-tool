import { readFileSync } from 'node:fs'
import { Command, CommanderError, Option } from 'commander'
import { clean } from './cleaner.js'
import { type Flags, parseOptions, settings } from './options.js'
import { askNames, label, review, size, total } from './prompts.js'
import { scan } from './scanner.js'

// Commander accepts the next flag as a required value, even for --help.
function argument(value: string) {
  if (value.startsWith('-')) throw new Error(`Expected a value, received ${JSON.stringify(value)}`)
  return value
}

function command(json: boolean) {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  return new Command()
    .name('wf-dd')
    .version(pkg.version)
    .description('Find directories by exact name. Cleanup uses the system trash by default.')
    .argument('[root]', 'directory to scan', '.')
    .option('-t, --target <names>', 'comma-separated names (default: node_modules)', argument)
    .option('-e, --exclude <names>', 'skip these directory names during discovery', argument)
    .option('--min-size <size>', 'minimum logical size, e.g. 500MB or 1GiB')
    .option('--older-than <age>', 'minimum time since latest modification, e.g. 12h, 90d, 2w')
    .addOption(
      new Option('--sort <key>', 'largest, oldest, or path first').choices([
        'size',
        'mtime',
        'name',
      ]),
    )
    .option('--config <file>', 'load an explicit JSON settings file', argument)
    .option('--dry-run', 'preview matches without changing files')
    .option('--json', 'machine-readable report (preview unless --yes is passed)')
    .option('-y, --yes', 'clean ALL matches without prompts')
    .option('--permanent', 'delete instead of moving to trash')
    .configureOutput({
      writeErr: (text) => {
        if (!json) process.stderr.write(text)
      },
    })
    .exitOverride()
}

function progress(title: string, enabled: boolean) {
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

export async function run(args: string[]) {
  const json = args.includes('--json')
  try {
    const program = command(json).parse(args, { from: 'user' })
    const flags = program.opts<Flags>()
    // A missing option value must not turn a requested preview into cleanup.
    if ((args.includes('--dry-run') && !flags.dryRun) || (json && !flags.json)) {
      throw new Error('Unexpected preview flag in an argument value')
    }
    const preview = !!flags.dryRun || (json && !flags.yes)
    const interactive = !preview && !flags.yes
    if (flags.dryRun && flags.yes) throw new Error('Cannot combine --dry-run with --yes')
    if (interactive && !(process.stdin.isTTY && process.stdout.isTTY)) {
      throw new Error('No interactive terminal. Use --dry-run for a preview or --yes to clean.')
    }
    const input = await settings(flags)
    if (interactive && !flags.target && flags.exclude === undefined && !flags.config) {
      Object.assign(input, await askNames(input.target, input.exclude))
    }
    const showProgress = !flags.json && !!process.stderr.isTTY
    const scanning = progress('Scanning directories', showProgress)
    const result = await scan(program.args[0] ?? '.', parseOptions(input), scanning)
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
        : await review(root, candidates, permanent)
    const cleaning = progress('Processed', showProgress)
    const { completed, errors } = await clean(root, selected, permanent, cleaning)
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
  } catch (error) {
    if (error instanceof CommanderError && (!json || !error.exitCode)) return error.exitCode
    if (error instanceof Error && error.name === 'ExitPromptError') return 130
    const message = error instanceof Error ? error.message : String(error)
    if (json) console.log(JSON.stringify({ error: message }))
    else console.error('wf-dd:', JSON.stringify(message))
    return 1
  }
}
