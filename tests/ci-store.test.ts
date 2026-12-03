import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { CiWatch, PrRef } from '../src/shared/ci'
import { CiWatchStore } from '../src/core/integrations/ci-store'
import { tempDir } from './helpers'

const REF: PrRef = { repo: 'acme/api', number: 7 }
const watch = (over: Partial<CiWatch> = {}): CiWatch => ({ ref: REF, autoFix: false, maxAttempts: 2, fixedShas: [], addedAt: 1, ...over })
const sha = (c: string) => c.repeat(40)

async function store() {
  const dir = await tempDir('aif-ci-store-')
  const file = join(dir, 'ci-watches.json')
  return { file, store: new CiWatchStore(file) }
}

describe('CiWatchStore', () => {
  it('starts empty, creates once, and keeps the first watch when asked again', async () => {
    const { store: s } = await store()
    expect(await s.list()).toEqual([])
    await s.create(watch({ autoFix: true }))
    await s.create(watch({ autoFix: false }))
    expect(await s.list()).toHaveLength(1)
    expect((await s.get({ repo: 'ACME/API', number: 7 }))?.autoFix).toBe(true)
  })

  it('merges a patch atomically, keeps the pull request, and never resurrects a removed watch', async () => {
    const { store: s } = await store()
    await s.create(watch())
    expect(await s.update(REF, { autoFix: true, ref: { repo: 'other/repo', number: 1 } } as Partial<CiWatch>)).toMatchObject({ autoFix: true, ref: REF })
    await s.remove(REF)
    expect(await s.update(REF, { lastCi: 'failure' })).toBeUndefined()
    expect(await s.list()).toEqual([])
  })

  it('rejects an invalid change instead of storing it', async () => {
    const { store: s } = await store()
    await s.create(watch())
    await expect(s.update(REF, { maxAttempts: 99 })).rejects.toThrow(/not valid/)
    await expect(s.update(REF, { fixedShas: ['nope'] })).rejects.toThrow(/not valid/)
    expect((await s.get(REF))?.maxAttempts).toBe(2)
  })

  it('serialises concurrent updates so none is lost', async () => {
    const { store: s } = await store()
    await s.create(watch())
    await Promise.all([
      s.update(REF, { autoFix: true }),
      s.update(REF, { lastSha: sha('a') }),
      s.update(REF, { lastCi: 'failure' }),
      s.update(REF, { describedAtSha: sha('b') })
    ])
    expect(await s.get(REF)).toMatchObject({ autoFix: true, lastSha: sha('a'), lastCi: 'failure', describedAtSha: sha('b') })
  })

  it('drops damaged entries and survives a damaged file', async () => {
    const { store: s, file } = await store()
    await writeFile(file, JSON.stringify([watch(), { ref: { repo: '../x', number: 1 } }, 'junk', watch({ ref: { repo: 'acme/web', number: 2 } })]))
    expect((await s.list()).map((w) => w.ref.repo)).toEqual(['acme/api', 'acme/web'])
    await writeFile(file, '{ not json')
    expect(await s.list()).toEqual([])
    await s.create(watch())
    expect(await s.list()).toHaveLength(1)
  })
})
