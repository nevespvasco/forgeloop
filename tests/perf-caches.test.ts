import { chmod, mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { Factory, Run, Settings } from '@shared/domain'
import { createSpendService } from '@core/spend'
import { clearExecutableCache, findExecutable } from '@core/providers/executable'
import { ProviderStore, SettingsStore } from '@core/store/stores'
import { tempDir } from './helpers'

describe('SettingsStore cache', () => {
  it('returns copies, so a caller cannot corrupt what the next caller sees', async () => {
    const store = new SettingsStore(join(await tempDir('aif-cache-'), 'settings.json'))
    const first = await store.get()
    first.dailyMaxTokens = 99
    expect((await store.get()).dailyMaxTokens).toBeUndefined()
  })

  it('reflects its own writes immediately and from the file in a new instance', async () => {
    const file = join(await tempDir('aif-cache-'), 'settings.json')
    const store = new SettingsStore(file)
    await store.get()
    await store.set({ dailyMaxTokens: 5 })
    expect((await store.get()).dailyMaxTokens).toBe(5)
    expect((await new SettingsStore(file).get()).dailyMaxTokens).toBe(5)
  })

  it('does not keep a read that raced with a write', async () => {
    const store = new SettingsStore(join(await tempDir('aif-cache-'), 'settings.json'))
    const reads = Promise.all([store.get(), store.get()])
    await store.set({ dailyMaxTokens: 7 })
    await reads
    expect((await store.get()).dailyMaxTokens).toBe(7)
  })
})

describe('ProviderStore cache', () => {
  it('reflects save and delete and hands out copies', async () => {
    const store = new ProviderStore(join(await tempDir('aif-cache-'), 'providers.json'))
    const list = await store.list()
    list.length = 0
    expect((await store.list()).length).toBeGreaterThan(0)
    await store.save({ id: 'mine', name: 'Mine', kind: 'cli', command: 'x', enabled: true } as never)
    expect((await store.list()).some((p) => p.id === 'mine')).toBe(true)
    await store.delete('mine')
    expect((await store.list()).some((p) => p.id === 'mine')).toBe(false)
  })
})

describe('spend service reads each finished run once', () => {
  const run = (id: string, status: Run['status']): Run =>
    ({
      id, status, startedAt: Date.now(), factoryId: 'f', factoryName: 'F', input: '', usage: { inputTokens: 0, outputTokens: 0 },
      stepRuns: [{ providerId: 'p', startedAt: Date.now(), usage: { inputTokens: 10, outputTokens: 5 }, output: 'x'.repeat(1000) }]
    }) as unknown as Run

  it('does not re-read finished runs, but keeps re-reading a run that is still going', async () => {
    const runs = [run('done', 'succeeded'), run('live', 'running')]
    const reads: string[] = []
    const spend = createSpendService({
      runs: {
        list: async () => runs.map((r) => ({ id: r.id, status: r.status, startedAt: r.startedAt }) as never),
        get: async (id) => (reads.push(id), runs.find((r) => r.id === id) ?? null)
      },
      providers: async () => [{ id: 'p', name: 'P' } as never],
      settings: async () => ({}) as Settings,
      getFactory: async () => null as Factory | null,
      firstUsableProvider: async () => undefined
    })
    const first = await spend.today()
    const second = await spend.today()
    expect(reads.filter((id) => id === 'done')).toHaveLength(1)
    expect(reads.filter((id) => id === 'live')).toHaveLength(2)
    expect(second.all.tokens).toBe(first.all.tokens)
    expect(first.all.tokens).toBe(30)
  })
})

describe('findExecutable memo', () => {
  it('remembers a miss for a short while and forgets on request', async () => {
    const dir = await tempDir('aif-bin-')
    const env = { PATH: dir } as NodeJS.ProcessEnv
    const name = 'perf-cache-tool'
    clearExecutableCache()
    expect(findExecutable(name, env)).toBeNull()
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, name), '#!/bin/sh\n')
    await chmod(join(dir, name), 0o755)
    expect(findExecutable(name, env)).toBeNull() // still the remembered miss
    clearExecutableCache()
    expect(findExecutable(name, env)).toBe(join(dir, name))
  })
})
