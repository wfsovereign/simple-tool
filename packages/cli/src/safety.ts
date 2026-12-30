import { lstat, realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, parse, relative, resolve, sep } from 'node:path'

export function inside(parent: string, child: string) {
  const rel = relative(parent, child)
  return rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)
}

const protectedPaths =
  process.platform === 'win32'
    ? [process.env.SystemRoot, process.env.ProgramFiles, process.env.ProgramData].filter(
        (entry): entry is string => !!entry,
      )
    : ['/bin', '/boot', '/dev', '/etc', '/proc', '/sbin', '/sys', '/System', '/usr', '/private/etc']

export async function resolveDirectory(input: string) {
  if (!input.trim()) throw new Error('Empty scan path')
  const path = resolve(input)
  if (!(await lstat(path)).isDirectory()) throw new Error(`Expected a non-link directory: ${path}`)
  return realpath(path)
}

export async function scanRoot(input: string) {
  const root = await resolveDirectory(input)
  const home = await realpath(homedir()).catch(() => resolve(homedir()))
  if (
    root === parse(root).root ||
    inside(root, home) ||
    protectedPaths.some((p) => inside(p, root) || inside(root, p)) ||
    root.split(sep).some((n) => /^\.git$/i.test(n))
  ) {
    throw new Error(`Protected scan root: ${root}`)
  }
  return root
}

export interface Candidate {
  path: string
  bytes: number
  mtimeMs: number
  dev: bigint
  ino: bigint
  ctimeNs: bigint
}

export interface Measured extends Candidate {
  latestChangeNs: bigint
}

export async function verify(root: string, item: Candidate) {
  const path = resolve(item.path)
  if (
    path === root ||
    inside(path, process.cwd()) ||
    !inside(root, path) ||
    path !== item.path ||
    (await realpath(path)) !== path
  ) {
    throw new Error('Unsafe or redirected path')
  }
  const stat = await lstat(path, { bigint: true })
  if (
    !stat.isDirectory() ||
    item.dev !== stat.dev ||
    item.ino !== stat.ino ||
    item.ctimeNs !== stat.ctimeNs
  ) {
    throw new Error('Directory changed since scan')
  }
}
