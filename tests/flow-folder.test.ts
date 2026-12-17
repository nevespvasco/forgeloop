import { describe, expect, it } from 'vitest'
import { FLOW_PROMPT_FILE, MAX_FLOW_PROMPT_FILES, flowFileReferences, joinFlowFolder, splitFlowFolder } from '@shared/flow-folder'

const envelope = (steps: unknown[]) => ({ format: 'forgeloop.workflow', schemaVersion: 1, exportedAt: 0, factory: { id: 'f', name: 'F', steps } })

describe('flow folders (ADR-0143)', () => {
  it('moves every non-empty prompt and system to a file and puts them back exactly', () => {
    const steps = [
      { id: 'a/../b', title: 'Plan the work!', prompt: 'line one\nline two', system: 'be brief\n' },
      { id: 'x', title: 'Plan the work!', prompt: '', system: '' },
      { id: 'loop', title: 'Loop', prompt: '', steps: [{ id: 'c', title: 'Fix', prompt: 'fix {{previous}}' }] }
    ]
    const { flowJson, files } = splitFlowFolder(envelope(steps))
    expect([...files.keys()]).toEqual(['prompts/01-plan-the-work.md', 'prompts/01-plan-the-work.system.md', 'prompts/03-01-fix.md'])
    for (const name of files.keys()) expect(name).toMatch(FLOW_PROMPT_FILE)
    expect(files.get('prompts/01-plan-the-work.md')).toBe('line one\nline two\n')
    const raw = JSON.parse(flowJson)
    expect(raw.factory.steps[0].prompt).toEqual({ file: 'prompts/01-plan-the-work.md', trailingNewline: false })
    expect(raw.factory.steps[0].system).toEqual({ file: 'prompts/01-plan-the-work.system.md' })
    expect(raw.factory.steps[1].prompt).toBe('')
    const joined = joinFlowFolder(raw, files)
    expect(joined).toEqual({ ok: true, envelope: envelope(steps) })
  })

  it('never takes a file name from a step id, and keeps names unique', () => {
    const { files } = splitFlowFolder(envelope([{ id: '../../etc', title: '', prompt: 'p' }, { id: 'x', title: '¡¡', prompt: 'q' }]))
    expect([...files.keys()]).toEqual(['prompts/01-step.md', 'prompts/02-step.md'])
  })

  it('is stable: splitting twice gives the same bytes', () => {
    const e = envelope([{ id: 'a', title: 'A', prompt: 'x' }])
    expect(splitFlowFolder(e).flowJson).toBe(splitFlowFolder(e).flowJson)
  })

  it('refuses references outside prompts/, missing files and too many files', () => {
    for (const file of ['../x.md', 'prompts/../x.md', '/etc/passwd', 'prompts/sub/x.md', 'prompts/x.txt', 'prompts/.hidden.md'])
      expect(flowFileReferences(envelope([{ id: 'a', title: 'A', prompt: { file } }])).ok, file).toBe(false)
    expect(joinFlowFolder(envelope([{ id: 'a', title: 'A', prompt: { file: 'prompts/a.md' } }]), new Map())).toMatchObject({ ok: false })
    const many = Array.from({ length: MAX_FLOW_PROMPT_FILES + 1 }, (_, i) => ({ id: `s${i}`, title: 'S', prompt: { file: `prompts/s${i}.md` } }))
    expect(flowFileReferences(envelope(many)).ok).toBe(false)
  })

  it('leaves the text inert: a template in a prompt file is not rendered', () => {
    const raw = envelope([{ id: 'a', title: 'A', prompt: { file: 'prompts/a.md' } }])
    const joined = joinFlowFolder(raw, new Map([['prompts/a.md', '{{files}} $(rm -rf ~)\n']]))
    expect(joined.ok && (joined.envelope as ReturnType<typeof envelope>).factory.steps[0]).toMatchObject({ prompt: '{{files}} $(rm -rf ~)\n' })
  })
})
