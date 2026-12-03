import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { removeTempDir } from './helpers'

/** Keeps creating run folders in `dir/runs` until stopped, like a run still saving while its test is torn down. */
function lateWriter(dir: string) {
  let stop = false
  const done = (async () => {
    for (let i = 0; !stop; i++) {
      await mkdir(join(dir, 'runs', `run_${i}`), { recursive: true }).catch(() => undefined)
      await writeFile(join(dir, 'runs', `run_${i}`, 'summary.json'), '{}').catch(() => undefined)
      await new Promise((r) => setTimeout(r, 1))
    }
  })()
  return async () => {
    stop = true
    await done
  }
}

describe('removeTempDir', () => {
  it('removes a folder that something is still writing into, where a plain rm -r fails with ENOTEMPTY', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    let plainFailures = 0
    let helperFailures = 0
    for (let attempt = 0; attempt < 20; attempt++) {
      const dir = await mkdtemp(join(tmpdir(), 'aif-late-'))
      await mkdir(join(dir, 'runs'))
      for (let i = 0; i < 200; i++) await mkdir(join(dir, 'runs', `old_${i}`)) // enough entries to give rm a window
      const stopWriter = lateWriter(dir)
      await new Promise((r) => setTimeout(r, 5))
      try {
        await rm(dir, { recursive: true, force: true })
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOTEMPTY') plainFailures++
      }
      await stopWriter()
      // The same situation again, now through the helper.
      const dir2 = await mkdtemp(join(tmpdir(), 'aif-late-'))
      await mkdir(join(dir2, 'runs'))
      for (let i = 0; i < 200; i++) await mkdir(join(dir2, 'runs', `old_${i}`))
      const stop2 = lateWriter(dir2)
      await new Promise((r) => setTimeout(r, 5))
      const removal = removeTempDir(dir2).catch(() => void helperFailures++)
      setTimeout(() => void stop2(), 30) // the writer stops shortly after, as a finished run does
      await removal
      await stop2()
      // A write that lands after a successful rm can recreate a folder; that is not what this checks. Tidy up.
      await rm(dir, { recursive: true, force: true })
      await rm(dir2, { recursive: true, force: true })
    }
    expect(helperFailures).toBe(0)
    // Documents the failure the helper exists for; it is timing dependent, so it is only reported, not required.
    console.log(`plain rm -r failed with ENOTEMPTY ${plainFailures} of 20 times; helper warned ${warn.mock.calls.length} times`)
    warn.mockRestore()
  }, 60000)
})
