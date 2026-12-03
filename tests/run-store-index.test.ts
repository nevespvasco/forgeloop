import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { Factory, Run } from '@shared/domain'
import { RunStore } from '@core/store/stores'
import { tempDir } from './helpers'

const factory = {
  id: 'f1', name: 'Demo', description: '', steps: [], createdAt: 0, updatedAt: 0, pinned: false
} as unknown as Factory

function makeRun(id: string, patch: Partial<Run> = {}): Run {
  return {
    id, factoryId: 'f1', factoryName: 'Demo', input: `input ${id}`, status: 'succeeded', startedAt: Number(id.replace(/\D/g, '')) || 1,
    stepRuns: [], usage: { inputTokens: 1, outputTokens: 2 }, factory, ...patch
  } as Run
}

describe('RunStore summary index', () => {
  it('writes summary.json next to run.json', async () => {
    const dir = await tempDir('aif-idx-')
    const store = new RunStore(dir)
    await store.save(makeRun('r1'))
    const summary = JSON.parse(await readFile(join(dir, 'r1', 'summary.json'), 'utf8')) as { id: string; input: string }
    expect(summary).toMatchObject({ id: 'r1', input: 'input r1' })
  })

  it('builds the list from summaries without parsing run.json', async () => {
    const dir = await tempDir('aif-idx-')
    await new RunStore(dir).save(makeRun('r1', { startedAt: 5 }))
    await writeFile(join(dir, 'r1', 'run.json'), '{ this is not json', 'utf8')
    const fresh = new RunStore(dir)
    expect((await fresh.list()).map((r) => r.id)).toEqual(['r1'])
  })

  it('reads runs written before summary.json existed and backfills it', async () => {
    const dir = await tempDir('aif-idx-')
    await mkdir(join(dir, 'old'), { recursive: true })
    await writeFile(join(dir, 'old', 'run.json'), JSON.stringify(makeRun('old', { startedAt: 3 })), 'utf8')
    const list = await new RunStore(dir).list()
    expect(list.map((r) => r.id)).toEqual(['old'])
    const backfilled = JSON.parse(await readFile(join(dir, 'old', 'summary.json'), 'utf8')) as { id: string }
    expect(backfilled.id).toBe('old')
  })

  it('ignores a summary that does not match its folder and stray files', async () => {
    const dir = await tempDir('aif-idx-')
    await mkdir(join(dir, 'r2'), { recursive: true })
    await writeFile(join(dir, 'r2', 'run.json'), JSON.stringify(makeRun('r2')), 'utf8')
    await writeFile(join(dir, 'r2', 'summary.json'), JSON.stringify({ id: 'someone-else', status: 'succeeded' }), 'utf8')
    await writeFile(join(dir, '.DS_Store'), 'x', 'utf8')
    const list = await new RunStore(dir).list()
    expect(list.map((r) => r.id)).toEqual(['r2'])
  })

  it('sorts newest first and survives many runs and concurrent first calls', async () => {
    const dir = await tempDir('aif-idx-')
    const writer = new RunStore(dir)
    for (let i = 1; i <= 40; i++) await writer.save(makeRun(`r${i}`, { startedAt: i }))
    const store = new RunStore(dir)
    const [a, b, c] = await Promise.all([store.list(), store.list(), store.list()])
    expect(a).toHaveLength(40)
    expect(a[0]?.id).toBe('r40')
    expect(b).toEqual(a)
    expect(c).toEqual(a)
  })

  it('keeps the index current after save and delete', async () => {
    const dir = await tempDir('aif-idx-')
    const store = new RunStore(dir)
    await store.save(makeRun('r1', { status: 'running' }))
    await store.save(makeRun('r1', { status: 'succeeded' }))
    expect((await store.list())[0]?.status).toBe('succeeded')
    await store.delete('r1')
    expect(await store.list()).toEqual([])
  })
})

describe('RunStore sequence numbers after a restart', () => {
  const finished = (output: string) => ({ type: 'step.finished', step: { path: 's', output } }) as never

  it('continues a run whose last event is small, without needing the whole file', async () => {
    const dir = await tempDir('aif-seq-')
    const first = new RunStore(dir)
    for (let i = 0; i < 5; i++) await first.append('r1', finished(`out ${i}`))
    const second = new RunStore(dir)
    const next = await second.append('r1', { type: 'run.finished', status: 'succeeded' } as never)
    expect(next.seq).toBe(6)
  })

  it('finds the last line even when it is far longer than the first read', async () => {
    const dir = await tempDir('aif-seq-')
    const first = new RunStore(dir)
    await first.append('r1', finished('small'))
    await first.append('r1', finished('x'.repeat(100_000)))
    const next = await new RunStore(dir).append('r1', { type: 'run.finished', status: 'succeeded' } as never)
    expect(next.seq).toBe(3)
  })

  it('starts at 1 for a run with no events and tolerates a damaged last line', async () => {
    const dir = await tempDir('aif-seq-')
    expect((await new RunStore(dir).append('fresh', finished('a'))).seq).toBe(1)
    await mkdir(join(dir, 'r2'), { recursive: true })
    await writeFile(join(dir, 'r2', 'events.jsonl'), JSON.stringify({ type: 'run.started', seq: 1 }) + '\n{"type":"step.fini', 'utf8')
    await expect(new RunStore(dir).append('r2', finished('b'))).rejects.toThrow() // the old behaviour: a corrupt trail is an error, not a silent reset
  })
})
