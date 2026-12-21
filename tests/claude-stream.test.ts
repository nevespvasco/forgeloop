import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { ClaudeStreamParser } from '../src/core/providers/claude-stream'
import type { Chunk } from '../src/core/providers/types'

/** Three lines captured from a real `claude -p --output-format stream-json --verbose` run: an assistant message, a rate-limit event and the result. */
const FIXTURE = readFileSync(new URL('./fixtures/claude-stream.jsonl', import.meta.url), 'utf8')

const run = (input: string, options = { reportCost: true }, size = input.length): { chunks: Chunk[]; parser: ClaudeStreamParser } => {
  const parser = new ClaudeStreamParser(options)
  const chunks: Chunk[] = []
  for (let at = 0; at < input.length; at += size) chunks.push(...parser.push(input.slice(at, at + size)))
  chunks.push(...parser.end())
  return { chunks, parser }
}

describe('ClaudeStreamParser', () => {
  it('keeps how many turns the agent took inside one call, and leaves it out when the CLI does not say', () => {
    const line = JSON.stringify({ type: 'result', result: 'ok', num_turns: 7, usage: { input_tokens: 1, output_tokens: 2 } })
    const usage = run(`${line}\n`).chunks.find((c) => c.type === 'usage')
    expect(usage).toEqual({ type: 'usage', usage: { inputTokens: 1, outputTokens: 2, turns: 7 } })
    const bare = run(`${JSON.stringify({ type: 'result', result: 'ok', usage: { input_tokens: 1, output_tokens: 2 } })}\n`).chunks.find((c) => c.type === 'usage')
    expect(bare).toEqual({ type: 'usage', usage: { inputTokens: 1, outputTokens: 2 } })
  })

  it('reads the answer, the real usage and the subscription windows from a real transcript', () => {
    const { chunks, parser } = run(FIXTURE)
    expect(chunks.find((c) => c.type === 'text')).toEqual({ type: 'text', text: 'ok' })
    expect(chunks.find((c) => c.type === 'usage')).toEqual({
      type: 'usage',
      usage: { inputTokens: 2 + 18385 + 34079, outputTokens: 4, cacheReadTokens: 34079, cacheWriteTokens: 18385, costUsd: expect.closeTo(0.00402, 5) }
    })
    const quota = chunks.find((c) => c.type === 'quota')
    expect(quota?.type === 'quota' && quota.windows.map((w) => [w.kind, w.usedFraction, w.status, w.source])).toEqual([
      ['five-hour', 0.16, 'ok', 'provider'],
      ['weekly', 0.12, 'ok', 'provider']
    ])
    expect(quota?.type === 'quota' && quota.windows[0]?.resetsAt).toBe(new Date(1796787000 * 1000).toISOString())
    expect(parser.sawResult).toBe(true)
    expect(parser.error).toBeUndefined()
  })

  it('gives the same chunks however the output is cut into pieces', () => {
    expect(run(FIXTURE, { reportCost: true }, 7).chunks).toEqual(run(FIXTURE).chunks)
  })

  it('leaves the cost out on a subscription: it is what the tokens would cost on the API, not what was paid', () => {
    const usage = run(FIXTURE, { reportCost: false }).chunks.find((c) => c.type === 'usage')
    expect(usage?.type === 'usage' && 'costUsd' in usage.usage).toBe(false)
  })

  it('skips lines that are not the shape it expects, and keeps going', () => {
    const noise = [
      '{"type":"system","subtype":"init","tools":[]}',
      '{"type":42}',
      '[1,2]',
      '{"type":"rate_limit_event","rate_limit_info":"nope"}',
      '{"type":"rate_limit_event","rate_limit_info":{"unifiedWindows":{"five_hour":{"utilization":"lots","resetsAt":-5},"overage":{"utilization":0.5},"seven_day_opus":{"utilization":0.9}}}}',
      '{"type":"result","result":"fine","total_cost_usd":"free","usage":{"input_tokens":-3,"output_tokens":5}}'
    ].join('\n')
    const { chunks, parser } = run(noise)
    expect(chunks).toContainEqual({ type: 'text', text: 'fine' })
    expect(chunks).toContainEqual({ type: 'usage', usage: { inputTokens: 0, outputTokens: 5 } })
    const quota = chunks.find((c) => c.type === 'quota')
    // `overage` is not a limit the app shows; a bad utilization or reset time is dropped from its window, not the window.
    expect(quota?.type === 'quota' && quota.windows.map((w) => [w.kind, w.label, w.usedFraction, w.resetsAt, w.status])).toEqual([
      ['five-hour', undefined, undefined, undefined, 'ok'],
      ['weekly-model', 'opus', 0.9, undefined, 'warning']
    ])
    expect(parser.sawResult).toBe(true)
  })

  it('maps the provider’s own words and a full window to blocked', () => {
    const line = (status: string, utilization: number) => `{"type":"rate_limit_event","rate_limit_info":{"unifiedWindows":{"five_hour":{"utilization":${utilization},"status":"${status}"}}}}\n`
    const windows = (input: string) => run(input).chunks.flatMap((c) => (c.type === 'quota' ? c.windows : []))
    expect(windows(line('rejected', 0.5))[0]?.status).toBe('blocked')
    expect(windows(line('allowed_warning', 0.1))[0]?.status).toBe('warning')
    expect(windows(line('allowed', 1))[0]?.status).toBe('blocked')
    expect(windows(line('allowed', 0.85))[0]?.status).toBe('warning')
  })

  it('reports a failed run as an error and not as an answer', () => {
    const { chunks, parser } = run('{"type":"result","is_error":true,"result":"Credit balance is too low"}\n')
    expect(chunks.some((c) => c.type === 'text')).toBe(false)
    expect(parser.error).toBe('Credit balance is too low')
  })

  it('shows output that is not stream-json at all as the answer, and has no result', () => {
    const { chunks, parser } = run('plain words\nmore words\n')
    expect(chunks).toEqual([{ type: 'text', text: 'plain words\nmore words\n' }])
    expect(parser.sawResult).toBe(false)
  })

  it('reads a last line that has no newline', () => {
    const { parser } = run('{"type":"result","result":"x"}')
    expect(parser.sawResult).toBe(true)
  })

  it('skips a line past the size cap whole, then reads the next', () => {
    const huge = `{"type":"user","blob":"${'x'.repeat(1_100_000)}"}\n`
    const { chunks } = run(`${huge}{"type":"result","result":"after"}\n`, { reportCost: true }, 100_000)
    expect(chunks).toContainEqual({ type: 'text', text: 'after' })
  })
})

describe('what a call records for measuring (time, cache lifetimes, the first request)', () => {
  const assistant = (read: number): string => JSON.stringify({ type: 'assistant', message: { usage: { input_tokens: 1, cache_read_input_tokens: read, cache_creation_input_tokens: 5 } } })
  const result = (extra: object, usage: object = {}): string => JSON.stringify({ type: 'result', result: 'ok', ...extra, usage: { input_tokens: 1, output_tokens: 2, ...usage } })
  const usageOf = (lines: string[]) => {
    const c = run(`${lines.join('\n')}\n`).chunks.find((x) => x.type === 'usage')
    return c?.type === 'usage' ? c.usage : undefined
  }

  it('keeps the call and model time, the split of cache writes by lifetime, and what the first request read from the cache', () => {
    const usage = usageOf([assistant(900), assistant(5000), result({ duration_ms: 1200.4, duration_api_ms: 800 }, { cache_creation: { ephemeral_5m_input_tokens: 10, ephemeral_1h_input_tokens: 20 } })])
    expect(usage).toMatchObject({ durationMs: 1200, apiDurationMs: 800, cacheWrite5mTokens: 10, cacheWrite1hTokens: 20, firstCacheReadTokens: 900 })
  })

  it('says a cold first request read nothing, and leaves out what the CLI does not report', () => {
    expect(usageOf([assistant(0), result({})])).toMatchObject({ firstCacheReadTokens: 0 })
    const bare = usageOf([result({ duration_ms: 'long' }, { cache_creation: 'no' })])
    for (const key of ['durationMs', 'apiDurationMs', 'cacheWrite5mTokens', 'cacheWrite1hTokens', 'firstCacheReadTokens']) expect(bare).not.toHaveProperty(key)
  })
})
