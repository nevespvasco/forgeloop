import { describe, expect, it } from 'vitest'
import { adoptKindDefaults, countAllSteps, createStep, lostByKindChange, stepsReadVariable } from '../src/renderer/src/lib/steps'
import { splitPatterns } from '../src/renderer/src/lib/patterns'

describe('countAllSteps', () => {
  it('counts command, device and pull request steps that countLeafSteps leaves out', () => {
    const steps = [createStep('plan'), { ...createStep('command'), command: 'npm test' }, createStep('device'), createStep('pull-request')]
    expect(countAllSteps(steps)).toBe(4)
  })

  it('counts the steps inside a loop or group, not the container', () => {
    const loop = createStep('loop') // review + refine
    const group = createStep('parallel') // two branches
    expect(countAllSteps([loop, group])).toBe(4)
  })

  it('says a factory of only commands has steps', () => {
    expect(countAllSteps([{ ...createStep('command'), command: 'make' }])).toBe(1)
  })
})

describe('lostByKindChange', () => {
  it('lists the command, failure and timeout settings a command step would lose', () => {
    const command = { ...createStep('command'), command: 'npm test', allowFailure: true, timeoutSec: 60 }
    expect(lostByKindChange(command, 'review')).toEqual(['its command', 'its "allow failure" and time limit'])
  })

  it('lists the device setup a device step would lose', () => {
    const device = { ...createStep('device'), device: { platform: 'ios' as const, screenshot: true } }
    expect(lostByKindChange(device, 'plan')).toEqual(['its device setup'])
  })

  it('lists the pull request settings', () => {
    expect(lostByKindChange(createStep('pull-request'), 'custom')).toEqual(['its pull request settings'])
  })

  it('loses nothing between two model kinds', () => {
    expect(lostByKindChange(createStep('plan'), 'review')).toEqual([])
  })

  it('loses nothing when an empty command step becomes a model step', () => {
    expect(lostByKindChange(createStep('command'), 'review')).toEqual([])
  })

  it('loses nothing when the kind does not change', () => {
    const command = { ...createStep('command'), command: 'npm test' }
    expect(lostByKindChange(command, 'command')).toEqual([])
  })
})

describe('splitPatterns', () => {
  it('splits a comma-separated list into one pattern each', () => {
    expect(splitPatterns('src/**/*.ts, README.md, docs')).toEqual(['src/**/*.ts', 'README.md', 'docs'])
  })

  it('splits on new lines too and drops blanks', () => {
    expect(splitPatterns('a\n\n b ,, c ')).toEqual(['a', 'b', 'c'])
  })

  it('removes repeats and keeps order', () => {
    expect(splitPatterns('a, b, a')).toEqual(['a', 'b'])
  })

  it('does not split inside braces, which are one glob', () => {
    expect(splitPatterns('src/**/*.{ts,tsx}, docs')).toEqual(['src/**/*.{ts,tsx}', 'docs'])
  })

  it('returns nothing for an empty box', () => {
    expect(splitPatterns('  ')).toEqual([])
  })
})

describe('adoptKindDefaults', () => {
  it('swaps in the new kind\'s title and prompt when the user never edited them', () => {
    const before = createStep('plan')
    const after = adoptKindDefaults(before, { ...before, kind: 'review' })
    expect(after.title).toBe('Review')
    expect(after.prompt).toBe(createStep('review').prompt)
  })

  it('keeps a prompt and a title the user wrote', () => {
    const before = { ...createStep('plan'), title: 'My plan', prompt: 'Do it my way {{input}}' }
    const after = adoptKindDefaults(before, { ...before, kind: 'review' })
    expect(after.title).toBe('My plan')
    expect(after.prompt).toBe('Do it my way {{input}}')
  })

  it('leaves the step alone when the kind did not change', () => {
    const step = createStep('plan')
    expect(adoptKindDefaults(step, step)).toBe(step)
  })
})

describe('stepsReadVariable', () => {
  it('finds a variable in a step prompt', () => {
    const steps = [{ ...createStep('custom'), prompt: 'Fix {{item}} now' }]
    expect(stepsReadVariable(steps, 'item')).toBe(true)
    expect(stepsReadVariable(steps, 'memory')).toBe(false)
  })

  it('finds it in a step inside a loop, and in a system prompt', () => {
    const loop = { ...createStep('loop'), steps: [{ ...createStep('custom'), prompt: 'x', system: 'Use {{memory}}' }] }
    expect(stepsReadVariable([loop], 'memory')).toBe(true)
  })

  it('does not match a different variable that starts the same way', () => {
    const steps = [{ ...createStep('custom'), prompt: '{{items}}' }]
    expect(stepsReadVariable(steps, 'item')).toBe(false)
  })

  it('allows spaces inside the braces', () => {
    const steps = [{ ...createStep('custom'), prompt: '{{ item }}' }]
    expect(stepsReadVariable(steps, 'item')).toBe(true)
  })
})
