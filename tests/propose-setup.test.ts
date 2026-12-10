import { describe, expect, it } from 'vitest'
import {
  ProposeSetupRequestSchema,
  SETUP_SYSTEM,
  extractJsonObject,
  parseSetupProposal,
  proposeSetupFromTask,
  skillNamesForPrompt
} from '../src/core/planner'
import { scripted } from './engine-helpers'

const STEPS = [
  { title: 'Plan', kind: 'plan', prompt: 'Plan {{input}}', gate: 'after', tier: 'strong', why: 'later steps follow it' },
  { title: 'Build', kind: 'generate', prompt: 'Build {{previous}}', tier: 'balanced' }
]

describe('extractJsonObject', () => {
  it('reads an object from fenced or chatty output', () => {
    expect(extractJsonObject('Sure!\n```json\n{"a":1}\n```')).toEqual({ a: 1 })
    expect(extractJsonObject('Here: {"a":{"b":[1]}} ok')).toEqual({ a: { b: [1] } })
  })
  it('does not take a list for a setup', () => {
    expect(() => extractJsonObject('[1,2]')).toThrow(/did not return a setup/)
    expect(() => extractJsonObject('nothing here')).toThrow(/did not return a setup/)
  })
})

describe('parseSetupProposal', () => {
  it('keeps a usable name, description, strategy, steps and the skills that exist', () => {
    const p = parseSetupProposal({ name: 'Retry sync', description: 'Adds retries.', modelStrategy: 'single', steps: STEPS, skills: ['review', 'nope', 7, 'review'] }, ['review', 'docs'])
    expect(p).toMatchObject({ name: 'Retry sync', description: 'Adds retries.', modelStrategy: 'single', skills: ['review'] })
    expect(p.steps.map((s) => s.title)).toEqual(['Plan', 'Build'])
    expect(p.steps[0]).toMatchObject({ gate: 'after', tier: 'strong' })
  })

  it('treats hostile fields as missing instead of failing the proposal', () => {
    const p = parseSetupProposal({ name: 42, description: { x: 1 }, modelStrategy: 'everything', steps: STEPS, skills: 'review' }, ['review'])
    expect(p.name).toBeUndefined()
    expect(p.description).toBeUndefined()
    expect(p.modelStrategy).toBe('by-kind')
    expect(p.skills).toEqual([])
  })

  it('flattens the name to one bounded line of plain text', () => {
    const p = parseSetupProposal({ name: `  Line one\n\nline two ${'x'.repeat(200)}`, steps: STEPS }, [])
    expect(p.name).not.toMatch(/\n/)
    expect(p.name?.length).toBeLessThanOrEqual(80)
  })

  it('never offers a skill that was not asked about', () => {
    expect(parseSetupProposal({ steps: STEPS, skills: ['secret-skill'] }, []).skills).toEqual([])
  })

  it('refuses a setup with no valid steps', () => {
    expect(() => parseSetupProposal({ name: 'x', steps: [{ title: '' }] }, [])).toThrow(/unexpected shape/)
    expect(() => parseSetupProposal({ name: 'x' }, [])).toThrow(/unexpected shape/)
  })
})

describe('proposeSetupFromTask', () => {
  it('asks the provider once, sending the task and only skill names', async () => {
    const fake = scripted(() => `\`\`\`json\n${JSON.stringify({ name: 'Retry', modelStrategy: 'by-kind', steps: STEPS, skills: ['review'] })}\n\`\`\``)
    const out = await proposeSetupFromTask(fake, 'Add retry with backoff', 'm', 'tree: src/', ['review', 'docs'], new AbortController().signal)
    expect(out.skills).toEqual(['review'])
    expect(fake.requests).toHaveLength(1)
    const request = fake.requests[0]
    expect(request).toMatchObject({ system: SETUP_SYSTEM, model: 'm' })
    expect(request?.prompt).toContain('Add retry with backoff')
    expect(request?.prompt).toContain('Available skills: review, docs')
    expect(request?.prompt).toContain('tree: src/')
  })

  it('says so when there are no skills to offer', async () => {
    const fake = scripted(() => JSON.stringify({ steps: STEPS }))
    await proposeSetupFromTask(fake, 'x', undefined, '', [], new AbortController().signal)
    expect(fake.requests[0]?.prompt).toContain('Available skills: (none)')
  })

  it('wraps a provider failure in a readable error', async () => {
    const failing = scripted(() => {
      throw new Error('boom')
    })
    await expect(proposeSetupFromTask(failing, 'x', undefined, '', [], new AbortController().signal)).rejects.toThrow(/Could not propose a setup: boom/)
  })
})

describe('request and skill names', () => {
  it('bounds the task and refuses an empty one', () => {
    expect(ProposeSetupRequestSchema.safeParse({ task: '   ' }).success).toBe(false)
    expect(ProposeSetupRequestSchema.safeParse({ task: 'x'.repeat(20_001) }).success).toBe(false)
    expect(ProposeSetupRequestSchema.parse({ task: '  do it  ' }).task).toBe('do it')
  })
  it('caps how many and how long the skill names sent to the model are', () => {
    const many = Array.from({ length: 100 }, (_, i) => `skill-${i}`)
    expect(skillNamesForPrompt(many)).toHaveLength(60)
    expect(skillNamesForPrompt(['ok', 'x'.repeat(65), '', 'ok'])).toEqual(['ok'])
  })
})

describe('what the planner asks of the model', () => {
  it('leaves asking questions to the app, and knows {{item}}', () => {
    expect(SETUP_SYSTEM).toContain('do NOT tell the model how to ask')
    expect(SETUP_SYSTEM).toContain('never guessed')
    expect(SETUP_SYSTEM).not.toContain('ends its answer with "Open questions"')
    expect(SETUP_SYSTEM).toContain('{{item}}')
    // {{feedback}} is added by the engine when a step is rejected, so the planner does not need to mention it.
    expect(SETUP_SYSTEM).not.toContain('{{feedback}}')
  })

  it('lets plan steps ask questions, whatever the model wrote, and no other step', () => {
    const steps = [
      { title: 'Plan it', kind: 'plan', prompt: 'p', askQuestions: false },
      { title: 'Build it', kind: 'generate', prompt: 'g', askQuestions: true },
      { title: 'Review it', kind: 'review', prompt: 'r' }
    ]
    const p = parseSetupProposal({ steps }, [])
    expect(p.steps.map((s) => s.askQuestions)).toEqual([true, undefined, undefined])
  })

  it('gives every proposed step the rule to say so instead of guessing', () => {
    const p = parseSetupProposal({ steps: STEPS }, [])
    expect(p.steps.length).toBeGreaterThan(0)
    for (const step of p.steps) expect(step.system).toMatch(/instead of guessing/)
  })
})

describe('every field of a proposed step', () => {
  const steps = (extra: Record<string, unknown>[]) =>
    extra.map((e, i) => ({ title: `Step ${i + 1}`, kind: 'custom', prompt: 'do it', tier: 'balanced', ...e }))

  it('keeps skills that exist, once each, per step, and drops the rest', () => {
    const p = parseSetupProposal({ steps: steps([{ skills: ['review', 'nope', 3, 'review'] }, { skills: ['docs'] }, {}]) }, ['review', 'docs'])
    expect(p.steps.map((s) => s.skills)).toEqual([['review'], ['docs'], undefined])
  })

  it('never saves a step\'s output to memory, whatever the model wrote (ADR-0080)', () => {
    const p = parseSetupProposal({ steps: steps([{ remember: true }, { remember: 'yes' }, { remember: false }]) }, [])
    expect(p.steps.map((s) => s.remember)).toEqual([false, false, false])
    expect(SETUP_SYSTEM).not.toMatch(/"remember"/)
  })

  it('points a condition at the id of an earlier step by its ref', () => {
    const p = parseSetupProposal(
      { steps: steps([{ ref: 'review' }, { when: { ref: 'review', op: 'contains', value: 'issues' } }, { when: { ref: 'previous', op: 'not-contains', value: 'ok' } }]) },
      []
    )
    expect(p.steps[1]?.when).toEqual({ source: p.steps[0]?.id, op: 'contains', value: 'issues' })
    expect(p.steps[2]?.when).toEqual({ source: 'previous', op: 'not-contains', value: 'ok' })
  })

  it('drops a condition that cannot run', () => {
    const p = parseSetupProposal(
      {
        steps: steps([
          { when: { ref: 'previous', value: 'x' } }, // nothing before the first step
          { ref: 'b', when: { ref: 'later', value: 'x' } }, // a step that comes later
          { ref: 'later', when: { ref: 'ghost', value: 'x' } }, // an unknown ref
          { when: { value: '   ' } }, // empty value
          { when: { value: 'x'.repeat(201) } }, // too long
          { when: { op: 'matches', value: '(a+)+$' } }, // catastrophic backtracking
          { when: { op: 'matches', value: '(' } }, // not a regex
          { when: { op: 'matches', value: 'fail(ed)?' } } // fine
        ])
      },
      []
    )
    expect(p.steps.map((s) => s.when?.value)).toEqual([undefined, undefined, undefined, undefined, undefined, undefined, undefined, 'fail(ed)?'])
  })

  it('asks the model for every field and a tier on every step', () => {
    for (const word of ['"ref"', '"skills"', '"when"', 'Give EVERY step a "tier"']) expect(SETUP_SYSTEM).toContain(word)
  })
})
