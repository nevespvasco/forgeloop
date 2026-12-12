import { chmod, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, parse, resolve } from 'node:path'

/** Per-file write chain so concurrent saves never interleave. */
const chains = new Map<string, Promise<unknown>>()

export interface AtomicWriteOptions {
  /** Permissions of the new file. Default `0600`, right for the app's own data; a user's note keeps the mode it had. */
  mode?: number
  /** Put the temporary file next to the target as a dot-file, so a program watching the folder (a vault) never indexes it. */
  hidden?: boolean
}

export async function atomicWrite(file: string, data: string | Uint8Array, options: AtomicWriteOptions = {}): Promise<void> {
  const previous = chains.get(file) ?? Promise.resolve()
  const next = previous
    .catch(() => undefined)
    .then(async () => {
      await mkdir(dirname(file), { recursive: true })
      const suffix = `${process.pid}.${Math.random().toString(36).slice(2)}.tmp`
      const tmp = options.hidden ? join(dirname(file), `.${basename(file)}.${suffix}`) : `${file}.${suffix}`
      const mode = options.mode ?? 0o600
      await writeFile(tmp, data, typeof data === 'string' ? { encoding: 'utf8', mode } : { mode })
      if (options.mode !== undefined) await chmod(tmp, mode) // the umask would otherwise drop bits the note had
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

/**
 * Empty the app's data folder, keeping the folder itself (ADR-0062). It deletes what is inside, never follows a link out of
 * the folder, and refuses a path that could be a whole disk or a home folder, whatever the caller passed.
 */
export async function resetDataDir(dir: string): Promise<void> {
  const target = resolve(dir)
  if (!isAbsolute(dir) || target === parse(target).root || target === resolve(homedir())) {
    throw new Error(`Refusing to erase ${dir}: it is not the app's own data folder.`)
  }
  for (const entry of await readdir(target).catch((error: NodeJS.ErrnoException) => (error.code === 'ENOENT' ? [] : Promise.reject(error)))) {
    await rm(resolve(target, entry), { recursive: true, force: true })
  }
  await mkdir(target, { recursive: true })
}
