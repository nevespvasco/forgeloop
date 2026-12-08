import { describe, expect, it } from 'vitest'
import type { SkillImportChoice, SkillImportPreview, SkillImportResult, SkillSummary } from '../src/shared/skills'
import { saveChoice, saveChoices, summarizeOutcomes, type ImportApi } from '../src/renderer/src/features/skills/importChoices'

const choice = (name: string): SkillImportChoice => ({ path: `skills/${name}`, url: `https://github.com/o/r/tree/abc/skills/${name}` })

function fakeApi(options: { replaces?: string[]; fail?: string[]; nested?: string[] } = {}) {
  let waiting = 0
  let peak = 0
  const committed: string[] = []
  const api: ImportApi = {
    async previewImport(url): Promise<SkillImportResult> {
      const name = url.split('/').pop() as string
      await Promise.resolve()
      if (options.fail?.includes(name)) throw new Error(`Error invoking remote method 'skills.previewImport': Error: no ${name}`)
      if (options.nested?.includes(name)) return { kind: 'choose', repo: 'o/r', commit: 'abc', choices: [], truncated: false }
      waiting++
      peak = Math.max(peak, waiting)
      return { token: `tok-${name}`, name, ...(options.replaces?.includes(name) ? { replaces: { commit: 'old', sha256: '' } } : {}) } as SkillImportPreview
    },
    async commitImport(token) {
      waiting--
      const name = token.replace('tok-', '')
      committed.push(name)
      return { name } as SkillSummary
    }
  }
  return { api, committed, peak: () => peak }
}

describe('saveChoice', () => {
  it('saves what was previewed', async () => {
    const { api, committed } = fakeApi()
    expect(await saveChoice(api, choice('a'))).toEqual({ status: 'saved', name: 'a' })
    expect(committed).toEqual(['a'])
  })
  it('reports a failure with a readable message instead of throwing', async () => {
    const { api } = fakeApi({ fail: ['a'] })
    expect(await saveChoice(api, choice('a'))).toEqual({ status: 'failed', error: 'no a' })
  })
  it('does not save a folder that holds several skills', async () => {
    const { api, committed } = fakeApi({ nested: ['a'] })
    expect((await saveChoice(api, choice('a'))).status).toBe('failed')
    expect(committed).toEqual([])
  })
  it('skips a replacement the user declined, and saves one they accepted', async () => {
    const declined = fakeApi({ replaces: ['a'] })
    expect(await saveChoice(declined.api, choice('a'), { confirmReplace: () => false })).toEqual({ status: 'skipped', name: 'a' })
    expect(declined.committed).toEqual([])
    const accepted = fakeApi({ replaces: ['a'] })
    expect((await saveChoice(accepted.api, choice('a'), { confirmReplace: () => true })).status).toBe('saved')
  })
})

describe('saveChoices', () => {
  it('saves in order, one at a time', async () => {
    const { api, committed, peak } = fakeApi()
    const outcomes = await saveChoices(api, ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map(choice))
    expect(committed).toEqual(['a', 'b', 'c', 'd', 'e', 'f', 'g'])
    expect(peak()).toBe(1)
    expect(outcomes.size).toBe(7)
  })
  it('leaves out paths already saved', async () => {
    const { api, committed } = fakeApi()
    await saveChoices(api, ['a', 'b', 'c'].map(choice), { skip: new Set(['skills/b']) })
    expect(committed).toEqual(['a', 'c'])
  })
  it('goes on after a failure', async () => {
    const { api, committed } = fakeApi({ fail: ['b'] })
    const outcomes = await saveChoices(api, ['a', 'b', 'c'].map(choice))
    expect(committed).toEqual(['a', 'c'])
    expect(outcomes.get('skills/b')?.status).toBe('failed')
  })
  it('stops before the next skill when aborted', async () => {
    const { api, committed } = fakeApi()
    const controller = new AbortController()
    await saveChoices(api, ['a', 'b', 'c'].map(choice), {
      signal: controller.signal,
      onProgress: (path, outcome) => {
        if (path === 'skills/a' && outcome !== 'saving') controller.abort()
      }
    })
    expect(committed).toEqual(['a'])
  })
  it('reports progress against the skills it will try', async () => {
    const { api } = fakeApi()
    const seen: string[] = []
    await saveChoices(api, ['a', 'b', 'c'].map(choice), { skip: new Set(['skills/a']), onProgress: (p, o, done, total) => seen.push(`${p}:${typeof o === 'string' ? o : o.status}:${done}/${total}`) })
    expect(seen).toEqual(['skills/b:saving:0/2', 'skills/b:saved:1/2', 'skills/c:saving:1/2', 'skills/c:saved:2/2'])
  })
})

describe('summarizeOutcomes', () => {
  it('counts each kind and leaves out zeros', () => {
    expect(summarizeOutcomes([{ status: 'saved', name: 'a' }])).toBe('1 skill imported')
    expect(summarizeOutcomes([{ status: 'saved', name: 'a' }, { status: 'saved', name: 'b' }, { status: 'failed', error: 'x' }, { status: 'skipped', name: 'c' }])).toBe('2 skills imported · 1 failed · 1 skipped')
  })
})
