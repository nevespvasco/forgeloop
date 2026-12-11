import { describe, expect, it } from 'vitest'
import type { SetupProposal } from '../src/shared/api'
import type { Step } from '../src/shared/domain'
import { composeBrief, factoryFromProposal, latestProposal, MAX_BRIEF_CHARS, proposalName, userRequests, type ChatTurn } from '../src/renderer/src/lib/homeChat'

const step = (id: string, kind: Step['kind'] = 'generate'): Step =>
  ({ id, title: id, kind, prompt: `do ${id}`, system: '', gate: 'none', remember: false, disabled: false }) as Step
const proposal = (patch: Partial<SetupProposal> = {}): SetupProposal => ({ modelStrategy: 'single', steps: [step('plan', 'plan'), step('build')], skills: [], ...patch })

describe('Home chat (ADR-0087)', () => {
  it('sends the first request alone, then folds later messages in as changes, in order', () => {
    expect(composeBrief(['  Add rate limiting  '])).toBe('Add rate limiting')
    const brief = composeBrief(['Add rate limiting', 'Also write tests', 'Use\nRedis'])
    expect(brief).toBe('Add rate limiting\n\nChanges asked for after the first draft, in order:\n- Also write tests\n- Use Redis')
    expect(composeBrief([])).toBe('')
    expect(composeBrief(['', '  '])).toBe('')
  })

  it('drops the oldest changes first when the brief grows too long, never the first request', () => {
    const first = 'Build the thing'
    const changes = Array.from({ length: 60 }, (_, i) => `change ${i} ${'x'.repeat(200)}`)
    const brief = composeBrief([first, ...changes])
    expect(brief.length).toBeLessThanOrEqual(MAX_BRIEF_CHARS)
    expect(brief.startsWith(first)).toBe(true)
    expect(brief).toContain('change 59')
    expect(brief).not.toContain('change 0 ')
  })

  it('reads the user messages and the newest proposal from the conversation', () => {
    const p1 = proposal({ name: 'One' })
    const p2 = proposal({ name: 'Two' })
    const turns: ChatTurn[] = [
      { id: '1', role: 'user', text: 'a' },
      { id: '2', role: 'assistant', kind: 'proposal', proposal: p1 },
      { id: '3', role: 'user', text: 'b' },
      { id: '4', role: 'assistant', kind: 'proposal', proposal: p2 },
      { id: '5', role: 'user', text: 'c' },
      { id: '6', role: 'assistant', kind: 'error', message: 'failed' }
    ]
    expect(userRequests(turns)).toEqual(['a', 'b', 'c'])
    expect(latestProposal(turns)).toBe(p2)
    expect(latestProposal([{ id: '1', role: 'user', text: 'a' }])).toBeUndefined()
  })

  it('names the factory from the proposal, else the first request, unique in the project', () => {
    const factories = [{ id: 'f1', name: 'Rate limiter', projectId: 'p1' }]
    expect(proposalName(proposal({ name: 'Rate limiter' }), 'x', factories, 'p1')).toBe('Rate limiter (copy)')
    expect(proposalName(proposal({ name: 'Rate limiter' }), 'x', factories, 'p2')).toBe('Rate limiter')
    expect(proposalName(proposal(), 'Fix the login bug\nmore detail', factories, 'p1')).toBe('Fix the login bug')
    expect(proposalName(proposal(), '   ', [], 'p1')).toBe('New factory')
  })

  it('builds a factory in the project with the task, every proposed step, the strategy and the skills', () => {
    const f = factoryFromProposal(proposal({ modelStrategy: 'by-kind', skills: ['tdd'], description: 'Adds limits' }), { projectId: 'p1', task: '  Add rate limiting ', name: 'Rate limiter', settings: undefined })
    expect(f).toMatchObject({ projectId: 'p1', task: 'Add rate limiting', name: 'Rate limiter', description: 'Adds limits', modelStrategy: 'by-kind', skills: ['tdd'] })
    expect(f.steps.map((s) => s.id)).toEqual(['plan', 'build'])
    // Every step gets a tier: the preset's where the model gave none.
    expect(f.steps.every((s) => s.tier !== undefined)).toBe(true)
  })
})
