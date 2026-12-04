import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

/** Per-file write chain so concurrent saves never interleave. */
const chains = new Map<string, Promise<unknown>>()

export async function atomicWrite(file: string, data: string | Uint8Array): Promise<void> {
  const previous = chains.get(file) ?? Promise.resolve()
  const next = previous
    .catch(() => undefined)
    .then(async () => {
      await mkdir(dirname(file), { recursive: true })
      const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`
      await writeFile(tmp, data, typeof data === 'string' ? { encoding: 'utf8', mode: 0o600 } : { mode: 0o600 })
      try {
        await rename(tmp, file)
      } catch (error) {
        await rm(tmp, { force: true })
        throw error
      }
    })
  chains.set(file, next)
  try {
    await next
  } finally {
    if (chains.get(file) === next) chains.delete(file)
  }
}

export async function readJson<T>(file: string): Promise<T | undefined> {
  try {
    return JSON.parse(await readFile(file, 'utf8')) as T
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw new Error(`Could not read ${file}: ${(error as Error).message}`, { cause: error })
  }
}

export async function writeJson(file: string, value: unknown): Promise<void> {
  await atomicWrite(file, JSON.stringify(value, null, 2) + '\n')
}
