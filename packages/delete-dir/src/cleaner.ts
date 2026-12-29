import { lstat, rm } from 'node:fs/promises'
import trash from 'trash'
import { type Candidate, verify } from './safety.js'
import { type Failure, failure } from './scanner.js'

async function moveToTrash(path: string) {
  await trash(path, { glob: false })
}

async function remove(path: string) {
  await rm(path, { recursive: true, maxRetries: 2 })
}

export async function clean(
  root: string,
  selected: Candidate[],
  permanent: boolean,
  progress?: (count: number) => void,
) {
  const completed: Candidate[] = []
  const errors: Failure[] = []
  const operation = permanent ? remove : moveToTrash
  async function one(item: Candidate) {
    try {
      await verify(root, item)
      await operation(item.path)
      const remaining = await lstat(item.path).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error
      })
      if (remaining) throw new Error('Directory still exists')
      completed.push(item)
    } catch (error) {
      errors.push(failure(item.path, error))
    }
    progress?.(completed.length + errors.length)
  }
  for (let i = 0; i < selected.length; i += 4) {
    await Promise.all(selected.slice(i, i + 4).map(one))
  }
  return { completed, errors }
}
