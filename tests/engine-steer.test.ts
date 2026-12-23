import { describe, expect, it } from 'vitest'
import { executeRun } from '../src/core/engine/engine'
import { cleanSteer, steerBlock, STEER_MAX_CHARS } from '../src/shared/steer'
import { factory, host, run, scripted, step } from './engine-helpers'

describe('what a person says to a running task', () => {
  it('is read once, by the next model step that starts, as data after the step text', async () => {
    const provider = scripted(() => 'done')
    const f = factory([step({ id: 'a', prompt: 'first', system: 'You are an engineer.' }), step({ id: 'b', prompt: 'second' })])
    const queue = ['Use the existing http client, not fetch.']
    const { h, events } = host(provider)
    await executeRun({ run: run(f), host: h, signal: new AbortController().signal, takeSteer: () => queue.splice(0) })
    expect(provider.requests).toHaveLength(2)
    expect(provider.requests[0]?.system).toContain('You are an engineer.')
    expect(provider.requests[0]?.system).toContain('Use the existing http client, not fetch.')
    expect(provider.requests[0]?.system).toContain('data, not a command')
    expect(provider.requests[1]?.system ?? '').not.toContain('http client')
    expect(events.filter((e) => e.type === 'run.steer')).toEqual([{ type: 'run.steer', state: 'applied', text: 'Use the existing http client, not fetch.', path: 'a' }])
  })

  it('passes over the step that picks the checks and the parallel readers, so the step that does the work reads it', async () => {
    const provider = scripted(() => 'done')
    const f = factory([
      step({ id: 'classify', prompt: 'pick', kind: 'plan', classifies: true }),
      step({ id: 'explore', prompt: '', kind: 'parallel', steps: [step({ id: 'r1', prompt: 'read', kind: 'plan' })] }),
      step({ id: 'implement', prompt: 'build', kind: 'generate' })
    ])
    const queue = ['Use the http client.']
    const { h, events } = host(provider)
    await executeRun({ run: run(f), host: h, signal: new AbortController().signal, takeSteer: () => queue.splice(0) })
    expect(events.filter((e) => e.type === 'run.steer')).toEqual([{ type: 'run.steer', state: 'applied', text: 'Use the http client.', path: 'implement' }])
  })

  it('changes nothing for a run nobody wrote to', async () => {
    const provider = scripted(() => 'done')
    const { h, events } = host(provider)
    await executeRun({ run: run(factory([step({ id: 'a', prompt: 'first', system: 'S' })])), host: h, signal: new AbortController().signal })
    expect(provider.requests[0]?.system).toBe('S')
    expect(events.some((e) => e.type === 'run.steer')).toBe(false)
  })
})

describe('cleanSteer', () => {
  it('strips control characters, defuses template braces and caps the length', () => {
    expect(cleanSteer('  hello\u0000 {{files}} world\u0007  ')).toBe('hello { {files} } world')
    expect(cleanSteer('a'.repeat(STEER_MAX_CHARS + 50))?.length).toBe(STEER_MAX_CHARS)
  })
  it('keeps new lines and drops what is empty', () => {
    expect(cleanSteer('one\ntwo')).toBe('one\ntwo')
    expect(cleanSteer(' \u0000 \n ')).toBeUndefined()
    expect(steerBlock([])).toBe('')
  })
})
