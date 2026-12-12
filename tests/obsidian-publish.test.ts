import { readFile, readdir, symlink } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { Factory, Run } from '../src/shared/domain'
import { buildObsidianNote } from '../src/shared/obsidian-publish'
import { parseFrontmatter } from '../src/shared/frontmatter'
import { fakeModel, harness, type Harness } from './service-harness'
import { tempDir, testProject } from './helpers'

const HOSTILE = 'Result\n```dataviewjs\ndv.view("x")\n```\nSee [[Secret]] and ![[Embed]] and <% tp.file.delete() %> and `$= dv.pages()` and [x](obsidian://open?vault=a)'

async function finishedRun(answer: string, options: { vault?: boolean; second?: boolean } = {}) {
  const model = await fakeModel(() => answer)
  const h: Harness = await harness()
  const vaultDir = await tempDir('vault-')
  const base = (await h.api.settings.get()).integrations
  const vaults = [{ id: 'notes', name: 'Notes', path: vaultDir, publishFolder: 'Forgeloop' }, ...(options.second ? [{ id: 'other', name: 'Other', path: await tempDir('vault2-') }] : [])]
  if (options.vault !== false) await h.api.settings.set({ integrations: { ...base, obsidian: { enabled: true, vaults } } })
  const ollama = (await h.api.providers.list()).find((p) => p.id === 'ollama')!
  await h.api.providers.save({ ...ollama, baseUrl: model.url, enabled: true, defaultModel: 'local', pricing: { '*': { inputPerMTok: 5000, outputPerMTok: 5000 } } })
  const created = await h.api.factories.createFromTemplate('pr-description', 'Release: notes', await testProject(h.api))
  const factory: Factory = await h.api.factories.save({ ...created, providerId: 'ollama', steps: [{ ...created.steps[0]!, id: 'work', title: 'Work', prompt: 'do it' }] })
  const { runId } = await h.api.runs.start({ factoryId: factory.id, input: 'Write the notes\nsecond line' })
  await h.finished(runId)
  return { h, run: (await h.api.runs.get(runId)) as Run, vaultDir }
}

describe('building the note', () => {
  it('writes a clean header, an inert body and a footer, from the run alone', () => {
    const note = buildObsidianNote({ factoryName: 'Ship: it', subject: 'Fix\nstatus: ready', runId: 'run_1', output: HOSTILE, startedAt: Date.UTC(2026, 4, 3), sourceUrl: 'https://example.com/i/1' })
    expect(note.fileName).toBe('2026-05-03 Ship it - Fix')
    const parsed = parseFrontmatter(note.text)
    expect(parsed.ok && Object.fromEntries([...parsed.frontmatter.fields].map(([k, v]) => [k, v]))).toEqual({
      'created-by': 'forgeloop', run: 'run_1', factory: 'Ship: it', date: '2026-05-03', source: 'https://example.com/i/1'
    })
    expect(note.text).not.toMatch(/```dataviewjs|<%|\[\[Secret|!\[\[|\(obsidian:/)
    expect(note.text).toMatch(/```text\n/)
    expect(note.text).toContain('_Sent from Forgeloop · run run_1_')
  })

  it('ignores a source that is not a web address and cuts a very long answer', () => {
    const note = buildObsidianNote({ factoryName: 'F', subject: 's', runId: 'r', output: 'x'.repeat(250_000), startedAt: 0, sourceUrl: 'obsidian://x' })
    expect(note.text).not.toContain('source:')
    expect(note.truncated).toBe(true)
    expect(note.text.length).toBeLessThan(205_000)
  })
})

describe('publishing a run as an Obsidian note', () => {
  it('previews the exact note, then creates it once, never over another, and records where', async () => {
    const { h, run, vaultDir } = await finishedRun(HOSTILE)
    const preview = await h.api.integrations.previewPublish({ runId: run.id, target: { kind: 'obsidian-note' } })
    expect(preview.target).toEqual({ kind: 'obsidian-note', vaultId: 'notes', folder: 'Forgeloop' })
    expect(preview.destination).toMatch(/^Obsidian · Notes \/ Forgeloop\/\d{4}-\d\d-\d\d Release notes - Write the notes\.md$/)
    expect(preview.body).not.toMatch(/dataviewjs|<%|\[\[Secret/)
    expect(await readdir(vaultDir)).toEqual([]) // a preview writes nothing

    await expect(h.api.integrations.publish({ runId: run.id, target: { kind: 'obsidian-note' } }, 'stale')).rejects.toThrow(/changed since/)
    const result = await h.api.integrations.publish({ runId: run.id, target: { kind: 'obsidian-note' } }, preview.digest)
    expect(result.destination).toMatch(/^Obsidian · Notes \/ Forgeloop\/.+\.md$/)
    const written = join(vaultDir, result.destination.split(' / ')[1]!)
    expect(await readFile(written, 'utf8')).toBe(preview.body.endsWith('\n') ? preview.body : `${preview.body}\n`)

    // A second publish makes a second note beside the first; the first is untouched.
    const again = await h.api.integrations.publish({ runId: run.id, target: { kind: 'obsidian-note' } }, preview.digest)
    expect(again.destination).not.toBe(result.destination)
    expect(await readdir(join(vaultDir, 'Forgeloop'))).toHaveLength(2)
    const events = (await h.api.runs.events(run.id)).filter((e) => e.type === 'integration.published')
    expect(events).toHaveLength(2)
    expect(events[0]).toMatchObject({ destination: result.destination })
  })

  it('takes the folder and vault from settings, and refuses unsafe or unlisted ones', async () => {
    const { h, run } = await finishedRun('ok', { second: true })
    const bad: Array<[object, RegExp]> = [
      [{ vaultId: 'notes', folder: '../out' }, /inside the vault|Hidden|path/i],
      [{ vaultId: 'notes', folder: '.obsidian/plugins' }, /Hidden/],
      [{ vaultId: 'notes', folder: '/etc' }, /inside the vault/],
      [{ vaultId: 'nope' }, /not in Settings/]
    ]
    for (const [extra, message] of bad) await expect(h.api.integrations.previewPublish({ runId: run.id, target: { kind: 'obsidian-note', ...extra } }), JSON.stringify(extra)).rejects.toThrow(message)
    await expect(h.api.integrations.previewPublish({ runId: run.id, target: { kind: 'obsidian-note' } })).rejects.toThrow(/Choose an Obsidian vault/)
    const ok = await h.api.integrations.previewPublish({ runId: run.id, target: { kind: 'obsidian-note', vaultId: 'other', folder: 'Reports/2026' } })
    expect(ok.destination).toContain('Obsidian · Other / Reports/2026/')
  })

  it('does not follow a symlinked folder out of the vault', async () => {
    const { h, run, vaultDir } = await finishedRun('ok')
    const outside = await tempDir('outside-')
    await symlink(outside, join(vaultDir, 'Forgeloop'))
    const preview = await h.api.integrations.previewPublish({ runId: run.id, target: { kind: 'obsidian-note' } })
    await expect(h.api.integrations.publish({ runId: run.id, target: { kind: 'obsidian-note' } }, preview.digest)).rejects.toThrow()
    expect(await readdir(outside)).toEqual([])
  })

  it('needs Obsidian switched on', async () => {
    const { h, run } = await finishedRun('ok', { vault: false })
    await expect(h.api.integrations.previewPublish({ runId: run.id, target: { kind: 'obsidian-note' } })).rejects.toThrow(/switched off/)
  })
})
