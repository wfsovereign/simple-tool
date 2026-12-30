import { readFileSync } from 'node:fs'
import { Argument, Command, CommanderError, Option } from 'commander'
import { positive } from './config.js'

// Commander otherwise accepts a following switch such as --help as a value.
function argument(value: string) {
  if (value.startsWith('-')) throw new Error(`Expected a value, received ${JSON.stringify(value)}`)
  return value
}

function common(command: Command) {
  return command
    .argument('[root]', 'directory to scan', '.')
    .option('--min-size <size>', 'minimum logical size, e.g. 500MB or 1GiB', argument)
    .option('--config <file>', 'override ~/.config/space/config.json with a JSON file', argument)
    .option('--json', 'machine-readable report (dd previews unless --yes is passed)')
}

async function menu() {
  const { select } = await import('@inquirer/prompts')
  return select({
    message: 'Space  ·  选择当前目录的操作',
    choices: [
      { name: '分析磁盘占用    space du', value: 'du' },
      { name: '清理指定目录    space dd', value: 'dd' },
      { name: '项目空间分析    space project', value: 'project' },
      { name: '检查共享缓存    space cache list', value: 'cache list' },
      { name: '预览清理计划    space clean', value: 'clean' },
      { name: '退出', value: 'exit' },
    ],
  })
}

export async function run(args: string[]) {
  if (args.length || !process.stdin.isTTY || !process.stdout.isTTY) return runCommand(args)
  try {
    while (true) {
      const choice = await menu()
      if (choice === 'exit') return 0
      const status = await runCommand(choice.split(' '), true)
      if (status === 130) return status
      console.log()
    }
  } catch (error) {
    return reportError(error, false)
  }
}

// Give each selection a fresh parser so options never carry over between actions.
async function runCommand(args: string[], fromMenu = false) {
  const json = args.includes('--json')
  let status = 0
  try {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
    const program = new Command()
      .name('space')
      .enablePositionalOptions()
      .description('Space · inspect disk usage and clean project directories')
      .version(pkg.version)
      .configureOutput({
        writeErr: (text) => {
          if (!json) process.stderr.write(text)
        },
      })
      .exitOverride()
    common(program.command('du'))
      .version(pkg.version)
      .description('Rank directories by logical size (read-only)')
      .option('--depth <levels>', 'display up to this many levels, starting at 1', positive)
      .option('--top <count>', 'show the largest N directories', positive)
      .action(async (path, flags) => {
        const { du } = await import('./du.js')
        status = await du(path, flags)
      })

    common(program.command('dd'))
      .version(pkg.version)
      .description('Find directories by exact name. Cleanup uses the system trash by default.')
      .option('-t, --target <names>', 'comma-separated names (default: node_modules)', argument)
      .option('-e, --exclude <names>', 'skip these directory names during discovery', argument)
      .option(
        '--older-than <age>',
        'minimum time since latest modification, e.g. 12h, 90d, 2w',
        argument,
      )
      .addOption(
        new Option('--sort <key>', 'largest, oldest, or path first').choices([
          'size',
          'mtime',
          'name',
        ]),
      )
      .option('--dry-run', 'preview matches without changing files')
      .option('-y, --yes', 'clean ALL matches without prompts')
      .option('--permanent', 'delete instead of moving to trash')
      .action(async (path, flags) => {
        if ((args.includes('--dry-run') && !flags.dryRun) || (json && !flags.json)) {
          throw new Error('Unexpected preview flag in an argument value')
        }
        const { dd } = await import('./dd.js')
        status = await dd(path, flags)
      })
    const projects = program
      .command('project')
      .enablePositionalOptions()
      .description('项目空间分析 · space project [目录] 默认进入交互分析，非终端只输出报告')
    const modes = {
      overview: '交互查看项目、调整闲置天数、选择项目清理（默认）',
      list: '列出全部项目和产物占用',
      idle: '只列出闲置项目',
    }
    for (const [mode, description] of Object.entries(modes)) {
      projects
        .command(mode, { isDefault: mode === 'overview' })
        .description(description)
        .argument('[root]', '项目所在目录', '.')
        .option('--days <count>', '闲置天数（默认 90）', positive)
        .addOption(new Option('--sort <key>', '按路径或产物大小排序').choices(['name', 'size']))
        .option('--config <file>', '指定配置文件', argument)
        .option('--json', '输出 JSON，不进入交互模式')
        .action(async (path, flags) => {
          status = await (await import('./project.js')).project(path, mode, flags, fromMenu)
        })
    }
    const caches = program
      .command('cache')
      .enablePositionalOptions()
      .description('Inspect shared caches and maintain supported stores')
    caches
      .command('list')
      .description('List npm, pnpm and Gradle caches')
      .option('--json', 'machine-readable report')
      .action(async (flags) => {
        status = await (await import('./cache.js')).cache('list', undefined, flags)
      })
    for (const mode of ['inspect', 'prune']) {
      const command = caches
        .command(mode)
        .description(
          mode === 'inspect' ? 'Inspect a cache' : 'Preview shared store maintenance (pnpm only)',
        )
        .addArgument(new Argument('<tool>').choices(['npm', 'pnpm', 'gradle']))
        .option('--json', 'machine-readable preview')
        .action(async (tool, flags) => {
          status = await (await import('./cache.js')).cache(mode, tool, flags)
        })
      if (mode === 'prune')
        command
          .option('--dry-run', 'preview only (default)')
          .option('--apply', 'confirm maintenance interactively')
    }
    program
      .command('clean')
      .description('Preview idle project artifacts and optional shared cache maintenance')
      .argument('[root]', 'directory to scan', '.')
      .option('--idle <age>', 'idle threshold, e.g. 90d', argument)
      .addOption(
        new Option(
          '--cache <tool>',
          'include shared maintenance with separate confirmation',
        ).choices(['pnpm']),
      )
      .option('--config <file>', 'override Space configuration', argument)
      .option('--dry-run', 'preview only (default)')
      .option('--apply', 'select and confirm interactively')
      .option('--json', 'machine-readable preview')
      .action(async (path, flags) => {
        status = await (await import('./clean.js')).unified(path, flags)
      })
    if (!args.length) {
      program.outputHelp()
      return 0
    }
    await program.parseAsync(args, { from: 'user' })
    return status
  } catch (error) {
    return reportError(error, json)
  }
}

function reportError(error: unknown, json: boolean) {
  if (error instanceof CommanderError && (!json || !error.exitCode)) return error.exitCode
  if (error instanceof Error && error.name === 'ExitPromptError') return 130
  const message = error instanceof Error ? error.message : String(error)
  if (json) console.log(JSON.stringify({ error: message }))
  else console.error('space:', JSON.stringify(message))
  return 1
}
