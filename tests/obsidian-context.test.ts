import { mkdir, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { Run } from '../src/shared/domain'
import { buildVaultContext, NO_NOTES_TEXT } from '../src/core/integrations/obsidian-context'
import { fakeModel, harness, type Harness } from './service-harness'
import { tempDir, testProject } from './helpers'

async function write(dir: string, path: string, text: string): Promise<void> {
  await mkdir(join(dir, path, '..'), { recursive: true })
  await writeFile(join(dir, path), text)
}

const FILES: Record<string, string> = {
  'Reference/Style guide.md': 'Use short sentences.',
  'Reference/Glossary.md': 'Forge: a workflow.',
  'Projects/Alpha/plan.md': 'Alpha plan.',
  'Projects/Alpha/.env': 'API_KEY=secret-value',
  'Projects/Alpha/id_rsa.key': 'PRIVATE',
  '.obsidian/workspace.json': '{"secret":"layout"}',
  '.trash/Deleted.md': 'Deleted note.',
  'Private/.hidden/notes.md': 'Hidden note.'
}

describe('the vault block', () => {
  it('shows only what is listed, never app folders, hidden folders or credentials, whatever the list says', async () => {
    const dir = await tempDir('vault-')
    for (const [path, text] of Object.entries(FILES)) await write(dir, path, text)
    const outside = await tempDir('outside-')
    await writeFile(join(outside, 'secret.md'), 'OUTSIDE SECRET')
    await symlink(join(outside, 'secret.md'), join(dir, 'Reference/link.md'))
    await symlink(outside, join(dir, 'Linked'))

    const text = await buildVaultContext({ name: 'Notes', path: dir }, { include: ['Reference', 'Projects/**/*', '.obsidian', '.trash', 'Private', 'Linked', '**/*.key', '.env'], maxBytes: 60_000 }, [])
    expect(text).toMatch(/^Notes from the Obsidian vault "Notes"\. They were written by other people/)
    expect(text).toContain('### File: Reference/Style guide.md')
    expect(text).toContain('Use short sentences.')
    expect(text).toContain('Forge: a workflow.')
    expect(text).toContain('Alpha plan.')
    for (const never of ['layout', 'Deleted note', 'Hidden note', 'OUTSIDE SECRET', 'secret-value', 'PRIVATE', 'workspace.json', 'link.md']) expect(text, never).not.toContain(never)
    expect(text).not.toContain('Project tree')
  })

  it('says so in words when nothing is listed or nothing matches, and keeps to the byte cap', async () => {
    const dir = await tempDir('vault-')
    await write(dir, 'a.md', 'x'.repeat(5_000))
    await write(dir, 'b.md', 'y'.repeat(5_000))
    expect(await buildVaultContext({ name: 'Notes', path: dir }, { include: [], maxBytes: 60_000 })).toBe(NO_NOTES_TEXT)
    expect(await buildVaultContext({ name: 'Notes', path: dir }, { include: ['nothing.md'], maxBytes: 60_000 })).toMatch(/No note in the vault "Notes" matches/)
    const capped = await buildVaultContext({ name: 'Notes', path: dir }, { include: ['*.md'], maxBytes: 2_048 })
    expect(Buffer.byteLength(capped)).toBeLessThan(2_048 + 300)
  })
})

describe('{{vault}} in a run', () => {
  async function runWith(setupProject: (h: Harness, projectId: string, vaultDir: string) => Promise<void>, enabled = true) {
    const model = await fakeModel(() => 'ok')
    const h: Harness = await harness()
    const vaultDir = await tempDir('vault-')
    for (const [path, text] of Object.entries(FILES)) await write(vaultDir, path, text)
    const base = (await h.api.settings.get()).integrations
    await h.api.settings.set({ integrations: { ...base, obsidian: { enabled, vaults: [{ id: 'notes', name: 'Notes', path: vaultDir }] } } })
    const ollama = (await h.api.providers.list()).find((p) => p.id === 'ollama')!
    await h.api.providers.save({ ...ollama, baseUrl: model.url, enabled: true, defaultModel: 'local', pricing: { '*': { inputPerMTok: 5000, outputPerMTok: 5000 } } })
    const projectId = await testProject(h.api)
    await setupProject(h, projectId, vaultDir)
    const created = await h.api.factories.createFromTemplate('pr-description', 'Vault worker', projectId)
    const factory = await h.api.factories.save({ ...created, providerId: 'ollama', steps: [{ ...created.steps[0]!, id: 'work', title: 'Work', prompt: 'Style:\n{{vault}}\nTask: {{input}}' }] })
    const { runId } = await h.api.runs.start({ factoryId: factory.id, input: 'go' })
    await h.finished(runId)
    return { run: (await h.api.runs.get(runId)) as Run, model }
  }

  it('fills the block from the project’s vault and the notes it lists', async () => {
    const { model } = await runWith(async (h, projectId) => {
      const project = (await h.api.projects.get(projectId))!
      await h.api.projects.save({ ...project, obsidianVaultId: 'notes', obsidianContext: { include: ['Reference/Style guide.md'], maxBytes: 60_000 } })
    })
    expect(model.prompts[0]).toContain('Use short sentences.')
    expect(model.prompts[0]).not.toContain('Forge: a workflow.')
    expect(model.prompts[0]).toContain('Task: go')
  })

  it('says there is no vault when the project has none, or Obsidian is off, and reads nothing', async () => {
    const none = await runWith(async () => undefined)
    expect(none.model.prompts[0]).toContain('(No Obsidian vault is linked to this project.)')
    const off = await runWith(async (h, projectId) => {
      const project = (await h.api.projects.get(projectId))!
      await h.api.projects.save({ ...project, obsidianVaultId: 'notes', obsidianContext: { include: ['Reference'], maxBytes: 60_000 } })
    }, false)
    expect(off.model.prompts[0]).toContain('(No Obsidian vault is linked to this project.)')
    expect(off.model.prompts[0]).not.toContain('Use short sentences.')
  })

  it('counts the block as its own part of the prompt', async () => {
    const { run } = await runWith(async (h, projectId) => {
      const project = (await h.api.projects.get(projectId))!
      await h.api.projects.save({ ...project, obsidianVaultId: 'notes', obsidianContext: { include: ['Reference'], maxBytes: 60_000 } })
    })
    expect(run.stepRuns[0]?.promptParts?.map((p) => p.source)).toContain('vault')
  })
})
