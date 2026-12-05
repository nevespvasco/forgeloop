import { mkdtemp, readdir, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach } from 'vitest'

const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.splice(0).map(removeTempDir))
})

export async function tempDir(prefix = 'aif-'): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

/**
 * Removes a temp folder even if something is still writing into it. A run's last writes can land while the test is
 * being torn down, and `rm -r` then fails with ENOTEMPTY ("directory not empty") because an entry appeared after it
 * had listed the folder; that made `tests/skills.test.ts` fail now and then on CI (issue #65).
 *
 * On the first failure it prints what is left, with how long ago each entry changed, so the writer can be found from
 * a CI log, and then retries a few times.
 */
export async function removeTempDir(dir: string): Promise<void> {
  try {
    await rm(dir, { recursive: true, force: true })
    return
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code !== 'ENOTEMPTY' && code !== 'EBUSY' && code !== 'EPERM') throw error
    console.warn(`[tempDir] ${code} while removing ${dir}; left over: ${await describeLeftovers(dir)}`)
  }
  await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
}

async function describeLeftovers(dir: string): Promise<string> {
  try {
    const names = await readdir(dir, { recursive: true })
    const shown = await Promise.all(
      names.slice(0, 20).map(async (name) => {
        const info = await stat(join(dir, name)).catch(() => undefined)
        return info ? `${name} (${Math.round(Date.now() - info.mtimeMs)} ms ago)` : `${name} (gone)`
      })
    )
    return shown.length > 0 ? shown.join(', ') + (names.length > 20 ? `, … ${names.length - 20} more` : '') : '(nothing)'
  } catch {
    return '(could not list)'
  }
}

const testProjects = new WeakMap<object, string>()

/** A saved project in a fresh temp folder, made once per services object: every factory belongs to one (ADR-0046). */
export async function testProject(api: { projects: { createFromFolder(path: string): Promise<{ id: string }> } }, folder?: string): Promise<string> {
  // A given folder is the project for that folder (the one that already has it, if any).
  if (folder) return (await api.projects.createFromFolder(folder)).id
  const known = testProjects.get(api.projects)
  if (known) return known
  const id = (await api.projects.createFromFolder(await tempDir('aif-prj-'))).id
  testProjects.set(api.projects, id)
  return id
}
