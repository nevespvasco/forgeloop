import { mkdir, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { JsonDirStore } from '../src/core/store/json-dir-store'
import { tempDir } from './helpers'

const ItemSchema = z.object({ id: z.string(), name: z.string(), rank: z.number().default(0) })
type Item = z.infer<typeof ItemSchema>

async function store() {
  const dir = await tempDir('aif-json-dir-')
  return { dir, items: new JsonDirStore<Item>(join(dir, 'items'), { schema: ItemSchema, label: 'item', compare: (a, b) => b.rank - a.rank }) }
}

describe('JsonDirStore', () => {
  it('saves, reads back, lists in the order it was given and deletes', async () => {
    const { items } = await store()
    await items.save({ id: 'a', name: 'A', rank: 1 })
    await items.save({ id: 'b', name: 'B', rank: 3 })
    expect((await items.list()).map((i) => i.id)).toEqual(['b', 'a'])
    expect(await items.get('a')).toEqual({ id: 'a', name: 'A', rank: 1 })
    await items.delete('a')
    expect(await items.get('a')).toBeNull()
    expect((await items.list()).map((i) => i.id)).toEqual(['b'])
  })

  it('applies the schema when it saves (defaults filled, bad data refused)', async () => {
    const { items } = await store()
    expect(await items.save({ id: 'a', name: 'A' } as Item)).toEqual({ id: 'a', name: 'A', rank: 0 })
    await expect(items.save({ id: 'b', name: 5 } as unknown as Item)).rejects.toThrow()
  })

  it('lists an empty or missing folder as nothing and skips files that no longer parse', async () => {
    const { items, dir } = await store()
    expect(await items.list()).toEqual([])
    await items.save({ id: 'a', name: 'A', rank: 1 })
    await writeFile(join(dir, 'items', 'broken.json'), '{ nope')
    await writeFile(join(dir, 'items', 'wrong.json'), JSON.stringify({ id: 1 }))
    await writeFile(join(dir, 'items', 'notes.txt'), 'ignored')
    expect((await items.list()).map((i) => i.id)).toEqual(['a'])
    expect(await items.get('wrong')).toBeNull()
  })

  it('refuses an id that could leave the folder, naming what it holds', async () => {
    const { items } = await store()
    for (const id of ['../x', 'a/b', '', 'a b']) await expect(items.get(id)).rejects.toThrow('Invalid item id.')
    await expect(items.delete('../x')).rejects.toThrow('Invalid item id.')
  })

  it('writes one file per id', async () => {
    const { items, dir } = await store()
    await mkdir(join(dir, 'items'), { recursive: true })
    await items.save({ id: 'a', name: 'A', rank: 0 })
    expect(await readdir(join(dir, 'items'))).toEqual(['a.json'])
  })
})
