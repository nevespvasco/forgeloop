import { describe, expect, it } from 'vitest'
import { StepKindSchema, StepSchema, type Step, type StepKind } from '../src/shared/domain'
import { LEAF_TRAITS, leafKindOf, leafProblem, type LeafHostCaps } from '../src/core/engine/leaf-kinds'

const step = (patch: Partial<Step>): Step => ({ id: 's', title: 'S', kind: 'custom', prompt: 'p', system: '', gate: 'none', remember: false, disabled: false, ...patch }) as Step
const full: LeafHostCaps = { pullRequests: true, devices: true, web: true, quality: true }
const none: LeafHostCaps = {}
const factoryWith = (projectPath?: string) => ({ context: { projectPath } })

describe('leafKindOf', () => {
  it('names the four ways a leaf step is carried out', () => {
    expect(leafKindOf(step({ kind: 'command' }))).toBe('command')
    expect(leafKindOf(step({ kind: 'device' }))).toBe('device')
    expect(leafKindOf(step({ kind: 'pull-request' }))).toBe('pull-request')
    expect(leafKindOf(step({ kind: 'quality' }))).toBe('quality')
    for (const kind of StepKindsThatAModelWrites()) expect(leafKindOf(step({ kind }))).toBe('model')
  })
})

function StepKindsThatAModelWrites(): StepKind[] {
  return ['plan', 'generate', 'review', 'refine', 'test', 'document', 'custom']
}

describe('leafKindOf is decided for every step kind', () => {
  it('has an answer for each kind in the schema: a leaf kind, or "not a leaf" for loop, parallel, for-each and route', () => {
    for (const kind of StepKindSchema.options) {
      if (kind === 'loop' || kind === 'parallel' || kind === 'for-each' || kind === 'route') expect(() => leafKindOf(step({ kind }))).toThrow(/not a leaf/)
      else expect(['command', 'device', 'pull-request', 'quality', 'model']).toContain(leafKindOf(step({ kind })))
    }
  })
})

describe('LEAF_TRAITS', () => {
  it('only a model step, or a pull request that is written by a model, uses a model', () => {
    expect(LEAF_TRAITS.model.usesModel(step({}))).toBe(true)
    expect(LEAF_TRAITS.command.usesModel(step({ kind: 'command' }))).toBe(false)
    expect(LEAF_TRAITS.device.usesModel(step({ kind: 'device' }))).toBe(false)
    expect(LEAF_TRAITS['pull-request'].usesModel(step({ kind: 'pull-request' }))).toBe(false)
    expect(LEAF_TRAITS['pull-request'].usesModel(step({ kind: 'pull-request', pullRequest: { writer: 'model' } as Step['pullRequest'] }))).toBe(true)
  })

  it('a command and a device step ask before they run unless the factory is trusted; a model step does not', () => {
    expect(LEAF_TRAITS.command.asksBeforeUnlessTrusted).toBe(true)
    expect(LEAF_TRAITS.device.asksBeforeUnlessTrusted).toBe(true)
    expect(LEAF_TRAITS.model.asksBeforeUnlessTrusted).toBe(false)
    expect(LEAF_TRAITS['pull-request'].asksBeforeUnlessTrusted).toBe(false)
  })

  it('a code quality step uses no model, asks before it runs unless the factory is trusted, and has no text to edit', () => {
    expect(LEAF_TRAITS.quality).toEqual({ usesModel: expect.any(Function), asksBeforeUnlessTrusted: true, alwaysAsksAfter: false, outputEditable: false })
    expect(LEAF_TRAITS.quality.usesModel(step({ kind: 'quality' }))).toBe(false)
  })

  it('a code quality step needs a build with the server and a project folder', () => {
    const quality = step({ kind: 'quality', prompt: '' })
    expect(leafProblem(quality, factoryWith('/work/app'), none)).toBe('This build has no code quality server.')
    expect(leafProblem(quality, factoryWith(), full)).toMatch(/Choose one in Setup/)
    expect(leafProblem(quality, factoryWith('/work/app'), full)).toBeUndefined()
  })

  it('a pull request is always shown before anything is written, and its text is not editable at that gate', () => {
    expect(LEAF_TRAITS['pull-request']).toMatchObject({ alwaysAsksAfter: true, outputEditable: false })
    expect(LEAF_TRAITS.model).toMatchObject({ alwaysAsksAfter: false, outputEditable: true })
  })
})

describe('leafProblem (checked before any approval is asked)', () => {
  it('a device target belongs to a command step only', () => {
    const target = { kind: 'android' } as Step['target']
    expect(leafProblem(step({ target }), factoryWith(), none)).toBe('Step "S" has a device target, which only command steps can use.')
    expect(leafProblem(step({ kind: 'command', command: 'ls', target }), factoryWith(), none)).toBeUndefined()
  })

  it('a command step needs a command', () => {
    expect(leafProblem(step({ kind: 'command', command: '  ' }), factoryWith(), none)).toBe('Command step "S" has no command.')
    expect(leafProblem(step({ kind: 'command', command: 'npm test' }), factoryWith(), none)).toBeUndefined()
  })

  it('a pull-request step needs a build that can open pull requests', () => {
    const pr = step({ kind: 'pull-request' })
    expect(leafProblem(pr, factoryWith(), none)).toBe('This build cannot open pull requests.')
    expect(leafProblem(pr, factoryWith(), full)).toBeUndefined()
  })

  it('a device step needs a project folder for the web app, and a build that can start it', () => {
    const web = step({ kind: 'device', app: { web: { command: 'npm run dev', url: 'http://localhost:3000' } } as unknown as Step['app'] })
    expect(leafProblem(web, factoryWith(), { ...full, web: false })).toBe('This build cannot start a web app.')
    expect(leafProblem(web, factoryWith(), full)).toMatch(/needs a project folder|Choose one in Setup/)
    expect(leafProblem(web, factoryWith('/work/app'), full)).toBeUndefined()
  })

  it('a model step has nothing to check up front', () => {
    expect(leafProblem(step({}), factoryWith(), none)).toBeUndefined()
  })
})

describe('the step schema still accepts what the engine runs', () => {
  it('parses a plain step', () => {
    expect(StepSchema.safeParse({ id: 'a', title: 'A', kind: 'plan' }).success).toBe(true)
  })
})
