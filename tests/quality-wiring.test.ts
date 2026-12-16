import { describe, expect, it } from 'vitest'
import { createPreviewQuality } from '../src/shared/quality-preview'
import type { DockerResult } from '../src/core/quality/sonarqube'
import { harness } from './service-harness'

const gone: DockerResult = { code: 1, stdout: '', stderr: '', missing: true }

describe('Code quality through the app services', () => {
  it('reports a missing Docker, never starts anything, and refuses a project that does not exist', async () => {
    const calls: string[][] = []
    const h = await harness({ quality: { docker: async (args) => (calls.push(args), gone), mapCount: async () => 1_048_576, platform: 'linux' } })
    expect(await h.api.quality.status()).toMatchObject({ state: 'no-docker', hasToken: false })
    expect(await h.api.quality.setup({ pull: true })).toMatchObject({ state: 'no-docker' })
    await expect(h.api.quality.analyse('missing')).rejects.toThrow(/does not exist/)
    // Only the version check ever ran: no container, no pull.
    expect(calls.every((c) => c[0] === 'version')).toBe(true)
  })
})

describe('Code quality in the UI preview', () => {
  it('asks before the big download, then goes ready, and stops', async () => {
    const preview = createPreviewQuality(async () => undefined)
    expect((await preview.status()).state).toBe('image-missing')
    expect((await preview.setup({ pull: false })).state).toBe('image-missing')
    expect((await preview.setup({ pull: true })).state).toBe('ready')
    expect((await preview.analyse()).clean).toBe(true)
    expect((await preview.stop()).state).toBe('stopped')
    await expect(preview.analyse()).rejects.toThrow(/not ready/)
  })
})
