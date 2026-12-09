import { describe, expect, it } from 'vitest'
import { promptBreakdown } from '../src/shared/prompt-breakdown'
import { renderTemplateParts } from '../src/shared/template'
import { contextMap } from '../src/renderer/src/lib/contextMap'

describe('renderTemplateParts', () => {
  it('splits written text from variable values and never re-expands a value', () => {
    const parts = renderTemplateParts('Hi {{input}} and {{files}}!', { input: '{{files}}', files: 'F' })
    expect(parts).toEqual([
      { kind: 'text', text: 'Hi ' },
      { kind: 'variable', name: 'input', text: '{{files}}' },
      { kind: 'text', text: ' and ' },
      { kind: 'variable', name: 'files', text: 'F' },
      { kind: 'text', text: '!' }
    ])
  })
})

describe('promptBreakdown', () => {
  it('sums tokens per source and leaves empty ones out', () => {
    const parts = promptBreakdown('Do it. {{files}} {{memory}} {{steps.a.output}}', { files: 'x'.repeat(400), memory: '', 'steps.a.output': 'y'.repeat(40) }, 'Be brief')
    const by = Object.fromEntries(parts.map((p) => [p.source, p.tokens]))
    expect(by.files).toBe(100)
    expect(by.memory).toBeUndefined()
    expect(by['earlier-steps']).toBe(10)
    expect(by.instructions).toBeGreaterThan(0)
    expect(by.system).toBeGreaterThan(0)
  })
})

describe('contextMap', () => {
  it('orders largest first, shares add to 100 and reports the cached share', () => {
    const m = contextMap([{ source: 'task', tokens: 25 }, { source: 'files', tokens: 75 }, { source: 'diff', tokens: 0 }], { inputTokens: 200, outputTokens: 5, cacheReadTokens: 50 })
    expect(m.segments.map((s) => s.source)).toEqual(['files', 'task'])
    expect(m.segments.reduce((a, s) => a + s.percent, 0)).toBeCloseTo(100)
    expect(m.cachedPercent).toBe(25)
    expect(contextMap(undefined, undefined).segments).toEqual([])
  })
})

import { setupProgress } from '../src/renderer/src/lib/setupProgress'

describe('setupProgress', () => {
  const c = (status: string) => ({ id: status, label: status, status }) as never
  it('is complete only when nothing fails or warns', () => {
    expect(setupProgress([c('ok'), c('ok')])).toEqual({ done: 2, total: 2, complete: true })
    expect(setupProgress([c('ok'), c('warn')])).toEqual({ done: 1, total: 2, complete: false })
    expect(setupProgress([c('fail')]).complete).toBe(false)
    expect(setupProgress([]).complete).toBe(false)
  })
})
