import { mkdir, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { Run, RunSummary, StepRun } from '../src/shared/domain'
import { readProjectFile, READ_FILE_LIMIT, stampProjectFiles, MAX_STAMPED_FILES } from '../src/core/project-files'
import { searchRuns, SEARCH_MAX_CHARS, SEARCH_MAX_RUNS, type SearchSource } from '../src/core/run-search'
import { tempDir } from './helpers'

describe('readProjectFile', () => {
  async function project() {
    const root = await tempDir()
    const outside = await tempDir()
    await mkdir(join(root, 'src/deep'), { recursive: true })
    await writeFile(join(root, 'src/a.ts'), 'export const a = 1\n')
    await writeFile(join(root, 'src/deep/ünï.txt'), 'héllo\n')
    await writeFile(join(outside, 'secret.txt'), 'TOP SECRET')
    return { root, outside }
  }

  it('reads text files, including nested and non-ASCII ones', async () => {
    const { root } = await project()
    expect(await readProjectFile(root, 'src/a.ts')).toEqual({ exists: true, content: 'export const a = 1\n' })
    expect(await readProjectFile(root, 'src/deep/ünï.txt')).toEqual({ exists: true, content: 'héllo\n' })
  })

  it('reports missing files and missing folders as not existing', async () => {
    const { root } = await project()
    expect(await readProjectFile(root, 'src/nope.ts')).toEqual({ exists: false })
    expect(await readProjectFile(root, 'nope/deeper/x.ts')).toEqual({ exists: false })
  })

  it('refuses paths that are not plain relative paths', async () => {
    const { root } = await project()
    for (const bad of ['../x', '/etc/passwd', 'src/../../x', '', 'a\\b', '~/x', 'src//a.ts', './src/a.ts', 'a\0b'])
      await expect(readProjectFile(root, bad), JSON.stringify(bad)).rejects.toThrow(/unsafe path/)
  })

  it('refuses symlinks to files, inside or outside the project', async () => {
    const { root, outside } = await project()
    await symlink(join(outside, 'secret.txt'), join(root, 'leak.txt'))
    await symlink(join(root, 'src/a.ts'), join(root, 'inside-link.ts'))
    await expect(readProjectFile(root, 'leak.txt')).rejects.toThrow(/symbolic link/)
    await expect(readProjectFile(root, 'inside-link.ts')).rejects.toThrow(/symbolic link/)
  })

  it('refuses to read through a symlinked directory that leaves the project', async () => {
    const { root, outside } = await project()
    await symlink(outside, join(root, 'linkdir'))
    await expect(readProjectFile(root, 'linkdir/secret.txt')).rejects.toThrow(/outside the project/)
    // and does not reveal whether files outside exist
    await expect(readProjectFile(root, 'linkdir/missing.txt')).rejects.toThrow(/outside the project/)
  })

  it('refuses directories', async () => {
    const { root } = await project()
    await expect(readProjectFile(root, 'src')).rejects.toThrow(/not a regular file/)
  })

  it('detects binary files and returns no content', async () => {
    const { root } = await project()
    await writeFile(join(root, 'img.bin'), Buffer.from([0x89, 0x50, 0x00, 0x01, 0x02]))
    expect(await readProjectFile(root, 'img.bin')).toEqual({ exists: true, binary: true })
  })

  it('does not treat a NUL after the first 8 KB as binary', async () => {
    const { root } = await project()
    await writeFile(join(root, 'late.txt'), Buffer.concat([Buffer.alloc(9000, 0x61), Buffer.from([0]), Buffer.from('z')]))
    expect((await readProjectFile(root, 'late.txt')).binary).toBeUndefined()
  })

  it('caps at 1 MB and flags truncation', async () => {
    const { root } = await project()
    await writeFile(join(root, 'big.txt'), 'x'.repeat(READ_FILE_LIMIT + 500))
    const result = await readProjectFile(root, 'big.txt')
    expect(result.truncated).toBe(true)
    expect(result.content?.length).toBe(READ_FILE_LIMIT)
    await writeFile(join(root, 'exact.txt'), 'y'.repeat(READ_FILE_LIMIT))
    expect((await readProjectFile(root, 'exact.txt')).truncated).toBeUndefined()
  })

  it('fails clearly when the project folder does not exist', async () => {
    await expect(readProjectFile('/no/such/project', 'a.ts')).rejects.toThrow(/Project folder not found/)
  })

  it('works when the project path itself is reached through a symlink', async () => {
    const { root } = await project()
    const holder = await tempDir()
    await symlink(root, join(holder, 'proj'))
    expect((await readProjectFile(join(holder, 'proj'), 'src/a.ts')).content).toBe('export const a = 1\n')
  })
})

describe('searchRuns', () => {
  const step = (path: string, title: string, prompt: string, output: string): StepRun => ({
    path, stepId: path, title, kind: 'custom', status: 'succeeded', output, prompt
  })
  const mkRun = (id: string, startedAt: number, input: string, steps: StepRun[] = [], status: Run['status'] = 'succeeded'): Run =>
    ({
      id, factoryId: 'f', factoryName: 'F', input, status, startedAt, stepRuns: steps,
      usage: { inputTokens: 0, outputTokens: 0 }, factory: {} as Run['factory']
    }) as Run
  const source = (runs: Run[]): SearchSource & { reads: string[] } => {
    const reads: string[] = []
    return {
      reads,
      list: async () =>
        runs
          .map((r): RunSummary => ({ id: r.id, factoryId: 'f', factoryName: 'F', status: r.status, startedAt: r.startedAt, usage: r.usage, input: r.input, stepCount: r.stepRuns.length, models: [] }))
          .sort((a, b) => b.startedAt - a.startedAt),
      get: async (id) => (reads.push(id), runs.find((r) => r.id === id) ?? null)
    }
  }

  it('finds matches in input, prompts and outputs, case-insensitively, newest first', async () => {
    const src = source([
      mkRun('old', 1, 'Fix the Login bug'),
      mkRun('new', 3, 'unrelated', [step('plan', 'Plan', 'p', 'We should refactor LOGIN handling'), step('code', 'Code', 'write login code', 'done')])
    ])
    const hits = await searchRuns(src, 'login')
    expect(hits.map((h) => [h.run.id, h.where, h.title])).toEqual([
      ['new', 'plan', 'Plan'],
      ['new', 'code', 'Code'],
      ['old', 'input', 'Task']
    ])
    expect(hits[0]?.snippet).toContain('LOGIN handling')
  })

  it('gives one hit per run and place even when prompt and output both match', async () => {
    const hits = await searchRuns(source([mkRun('r', 1, 'needle here', [step('s', 'S', 'a needle', 'another needle')])]), 'needle')
    expect(hits.map((h) => h.where)).toEqual(['input', 's'])
  })

  it('requires at least two characters and ignores whitespace-only queries', async () => {
    const src = source([mkRun('r', 1, 'abc')])
    expect(await searchRuns(src, 'a')).toEqual([])
    expect(await searchRuns(src, '  a ')).toEqual([])
    expect(await searchRuns(src, '   ')).toEqual([])
    expect((await searchRuns(src, 'ab')).length).toBe(1)
  })

  it('treats the query as plain text, not a regular expression', async () => {
    const src = source([mkRun('r', 1, 'cost is $5 (approx) [x]')])
    expect((await searchRuns(src, '$5 (approx)')).length).toBe(1)
    expect((await searchRuns(src, '.*')).length).toBe(0)
    expect((await searchRuns(src, '[x]')).length).toBe(1)
  })

  it('stops at the limit', async () => {
    const runs = Array.from({ length: 10 }, (_, i) => mkRun(`r${i}`, i, 'common phrase'))
    expect(await searchRuns(source(runs), 'common', 3)).toHaveLength(3)
    expect(await searchRuns(source(runs), 'common')).toHaveLength(10)
    expect(await searchRuns(source(runs), 'common', 0)).toEqual([])
  })

  it('builds a snippet of about 160 characters around the first match', async () => {
    const text = `${'a'.repeat(500)} NEEDLE ${'b'.repeat(500)}`
    const [hit] = await searchRuns(source([mkRun('r', 1, text)]), 'needle')
    expect(hit?.snippet).toContain('NEEDLE')
    expect(hit?.snippet.startsWith('…')).toBe(true)
    expect(hit?.snippet.endsWith('…')).toBe(true)
    expect(hit?.snippet.length).toBeGreaterThan(140)
    expect(hit?.snippet.length).toBeLessThan(180)
    const [short] = await searchRuns(source([mkRun('r', 1, 'tiny needle')]), 'needle')
    expect(short?.snippet).toBe('tiny needle')
  })

  it('collapses whitespace in snippets', async () => {
    const [hit] = await searchRuns(source([mkRun('r', 1, 'line one\n\n   needle\tthere')]), 'needle')
    expect(hit?.snippet).toBe('line one needle there')
  })

  it('skips runs that are still running', async () => {
    const src = source([mkRun('live', 2, 'needle', [], 'running'), mkRun('done', 1, 'needle')])
    expect((await searchRuns(src, 'needle')).map((h) => h.run.id)).toEqual(['done'])
  })

  it('only looks at the newest 300 runs', async () => {
    const runs = Array.from({ length: SEARCH_MAX_RUNS + 20 }, (_, i) => mkRun(`r${i}`, i, i < 20 ? 'ancient needle' : 'nothing'))
    const src = source(runs)
    expect(await searchRuns(src, 'needle')).toEqual([])
    expect(src.reads).toHaveLength(SEARCH_MAX_RUNS)
  })

  it('stops reading once about 2 MB of text has been scanned', async () => {
    const big = 'z'.repeat(1_000_000)
    const runs = [mkRun('a', 4, big), mkRun('b', 3, big), mkRun('c', 2, big), mkRun('d', 1, 'needle')]
    const src = source(runs)
    expect(await searchRuns(src, 'needle')).toEqual([])
    expect(src.reads.length).toBeLessThan(4)
    expect(SEARCH_MAX_CHARS).toBe(2 * 1024 * 1024)
  })

  it('skips runs that cannot be read', async () => {
    const src: SearchSource = {
      list: async () => [{ id: 'bad', factoryId: 'f', factoryName: 'F', status: 'failed', startedAt: 2, usage: { inputTokens: 0, outputTokens: 0 }, input: '', stepCount: 0, models: [] }],
      get: async () => {
        throw new Error('corrupt')
      }
    }
    expect(await searchRuns(src, 'anything')).toEqual([])
  })
})

describe('stampProjectFiles (ADR-0155)', () => {
  it('stamps a file by its bytes, a gone one as deleted, and refuses links and unsafe paths with null', async () => {
    const dir = await tempDir('aif-stamp-')
    await mkdir(join(dir, 'src'))
    await writeFile(join(dir, 'src', 'a.ts'), 'one')
    await writeFile(join(dir, 'outside.txt'), 'x')
    await symlink(join(dir, 'outside.txt'), join(dir, 'src', 'link.ts'))
    const first = await stampProjectFiles(dir, ['src/a.ts', 'src/gone.ts', 'src/link.ts', '../etc/passwd', 'src'])
    expect(first['src/a.ts']).toMatch(/^sha256:[0-9a-f]{64}$/)
    expect(first['src/gone.ts']).toBe('deleted')
    expect(first['src/link.ts']).toBeNull()
    expect(first['../etc/passwd']).toBeNull()
    expect(first.src).toBeNull()
    expect((await stampProjectFiles(dir, ['src/a.ts']))['src/a.ts']).toBe(first['src/a.ts'])
    await writeFile(join(dir, 'src', 'a.ts'), 'two')
    expect((await stampProjectFiles(dir, ['src/a.ts']))['src/a.ts']).not.toBe(first['src/a.ts'])
  })

  it('refuses a list longer than the cap', async () => {
    const dir = await tempDir('aif-stamp-cap-')
    await expect(stampProjectFiles(dir, Array.from({ length: MAX_STAMPED_FILES + 1 }, (_, i) => `f${i}`))).rejects.toThrow(/Too many/)
  })
})
