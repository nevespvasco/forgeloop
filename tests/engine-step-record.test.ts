import { describe, expect, it } from 'vitest'
import { executeRun } from '../src/core/engine/engine'
import type { Chunk, ModelProvider } from '../src/core/providers/types'
import { factory, host, run, step } from './engine-helpers'

describe('what a step keeps for the person who reads it later (ADR-0180)', () => {
  it('keeps the instructions as they were sent, and each tool call in its last state', async () => {
    let sent: string | undefined
    const provider: ModelProvider = {
      id: 'p',
      name: 'P',
      async *generate(request): AsyncGenerator<Chunk> {
        if (request.system) sent = request.system
        yield { type: 'tool', call: { id: 'a', title: 'npm test', kind: 'execute', status: 'in_progress' } }
        yield { type: 'tool', call: { id: 'a', title: 'npm test', kind: 'execute', status: 'completed', output: '12 passed' } }
        yield { type: 'text', text: 'done' }
      }
    }
    const { h, events } = host(provider)
    const r = run(factory([step({ id: 'a', prompt: 'first', system: 'You build {{input}}.' }), step({ id: 'b', prompt: 'second', system: '' })]))
    const finished = await executeRun({ run: r, host: h, signal: new AbortController().signal })
    const [first, second] = finished.stepRuns
    expect(first?.systemPrompt).toBe(`You build ${r.input}.`)
    expect(sent).toBe(first?.systemPrompt)
    expect(second?.systemPrompt).toBeUndefined()
    expect(first?.toolCalls).toEqual([{ id: 'a', title: 'npm test', kind: 'execute', status: 'completed', output: '12 passed' }])
    expect(first?.output).toBe('done')
    expect(events.filter((e) => e.type === 'step.tool' && e.path === 'a')).toHaveLength(2)
  })
})
