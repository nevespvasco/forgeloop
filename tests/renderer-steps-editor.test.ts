import { describe, expect, it } from 'vitest'
import type { ProviderView, Step, StepKind } from '../src/shared/domain'
import { providerNotes } from '../src/renderer/src/features/factories/model/providerNotes'
import { addableKinds, isNestedIn, misplacedKind, switchableKinds, type NestedIn } from '../src/renderer/src/features/factories/steps/stepKinds'
import { asksFirst, listFacts, plainInstructions, stepLine } from '../src/renderer/src/features/factories/steps/stepText'
import { VARIABLE_NAMES } from '../src/renderer/src/features/factories/steps/variableNames'
import { createStep, KIND_META } from '../src/renderer/src/lib/steps'
import { BASE_VARIABLES } from '../src/renderer/src/lib/templateLint'

const step = (kind: StepKind, extra: Partial<Step> = {}): Step => ({ ...createStep(kind), id: kind, ...extra })
const CONTAINERS: readonly NestedIn[] = ['loop', 'parallel', 'for-each']

describe('which steps can go where', () => {
  it('offers every kind at the top level', () => {
    expect([...addableKinds()].sort()).toEqual(Object.keys(KIND_META).sort())
  })

  it('never offers a container inside a container', () => {
    for (const nested of CONTAINERS) expect(addableKinds(nested).filter(isNestedIn)).toEqual([])
  })

  it('leaves out what the engine skips or refuses in each container', () => {
    const missing = (nested: NestedIn): StepKind[] => addableKinds().filter((k) => !isNestedIn(k) && !addableKinds(nested).includes(k)).sort()
    expect(missing('loop')).toEqual([])
    expect(missing('parallel')).toEqual(['pull-request', 'route'])
    expect(missing('for-each')).toEqual(['device', 'pull-request', 'route'])
  })

  it('switches a nested step only to kinds that run there, and keeps showing one that does not', () => {
    expect(switchableKinds('plan', 'for-each')).not.toContain('device')
    expect(switchableKinds('device', 'for-each')).toContain('device')
    expect(misplacedKind('device', 'for-each')).toMatch(/cannot run inside/)
    expect(misplacedKind('device', 'loop')).toBeUndefined()
    expect(misplacedKind('device')).toBeUndefined()
    // A loop runs a container an older factory put in it, so it is not called broken.
    expect(misplacedKind('for-each', 'loop')).toBeUndefined()
    // Only a step with a type to change is told to change it.
    expect(misplacedKind('device', 'for-each')).toContain('Change its type')
    expect(misplacedKind('route', 'parallel')).not.toContain('Change its type')
  })
})

describe('what the list says about a step', () => {
  const device = (): string => 'device'

  it('reads instructions without headings and variables', () => {
    expect(plainInstructions('## Task\n{{input}}\n\nWrite the `plan` for {{input}} now.\n```\n')).toBe('Write the plan for … now.')
    expect(stepLine(step('plan', { prompt: '' }), device)).toBe('No instructions yet')
    expect(stepLine(step('plan', { prompt: '{{input}}' }), device)).toBe('Passes its input on to the model')
    expect(stepLine(step('command', { command: 'npm test' }), device)).toBe('$ npm test')
  })

  it('says nothing about defaults', () => {
    expect(listFacts(step('plan', { remember: false }))).toEqual([])
    expect(listFacts(step('command', { remember: false, allowFailure: true }))).toEqual(['Keeps going if it fails'])
  })

  it('marks what asks before it runs, whatever trust says for a pull request', () => {
    expect(asksFirst(step('command', { gate: 'none' }), false)).toBe(true)
    expect(asksFirst(step('command', { gate: 'none' }), true)).toBe(false)
    expect(asksFirst(step('command', { gate: 'before' }), true)).toBe(true)
    expect(asksFirst(step('pull-request'), true)).toBe(true)
    expect(asksFirst(step('plan'), false)).toBe(false)
  })

  it('has a plain name for every variable', () => {
    expect(BASE_VARIABLES.map((v) => v.name).filter((name) => !VARIABLE_NAMES[name])).toEqual([])
  })
})

describe('what a model choice means for each provider', () => {
  const provider = (id: string, extra: Partial<ProviderView>): ProviderView => ({ id, name: id, enabled: true, args: [], ...extra }) as ProviderView
  const rows = (...ids: (string | undefined)[]) => ids.map((providerId) => ({ resolution: { providerId } })) as unknown as Parameters<typeof providerNotes>[0]

  it('explains programs and agents once each, and leaves API providers alone', () => {
    const providers = [provider('api', { kind: 'anthropic-api' }), provider('flag', { kind: 'cli', modelFlag: '--model' }), provider('arg', { kind: 'cli', args: ['-m', '{model}'] }), provider('own', { kind: 'cli' }), provider('agent', { kind: 'acp' })]
    const notes = providerNotes(rows('api', 'flag', 'flag', 'arg', 'own', 'agent', undefined, 'gone'), providers)
    expect(notes.map((n) => [n.providerId, n.ignored])).toEqual([['flag', false], ['arg', false], ['own', true], ['agent', false]])
  })
})
