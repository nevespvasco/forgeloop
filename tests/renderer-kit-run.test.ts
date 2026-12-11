import { describe, expect, it } from 'vitest'
import { barsToSpans, planToTrail, toKitToolCall } from '../src/renderer/src/kit/run'
import type { WaterfallBar } from '../src/renderer/src/lib/waterfall'

describe('run console data for the kit', () => {
  it('turns an agent tool call into the kit card, with a failure carrying its output', () => {
    const ok = toKitToolCall({ id: 'a', title: 'Read src/a.ts', kind: 'read', status: 'completed', locations: ['src/a.ts'] })
    expect(ok).toMatchObject({ name: 'read', status: 'success', label: 'Read src/a.ts', result: { files: ['src/a.ts'] } })
    const failed = toKitToolCall({ id: 'b', title: 'npm test', kind: 'execute', status: 'failed', input: 'npm test', output: '2 failing' })
    expect(failed).toMatchObject({ status: 'error', error: '2 failing', args: { input: 'npm test' } })
    expect(toKitToolCall({ id: 'c', title: 'x', status: 'in_progress' }).status).toBe('running')
  })

  it('counts the lines an edit added and removed', () => {
    const call = toKitToolCall({ id: 'd', title: 'Edit', kind: 'edit', status: 'completed', diffs: [{ path: 'a.ts', oldText: 'a\nb', newText: 'a\nb\nc' }] })
    expect(call.result).toEqual({ changes: [{ path: 'a.ts', added: 3, removed: 2 }] })
  })

  it('maps the plan entries to the three trail states', () => {
    expect(planToTrail([{ content: 'a', status: 'completed' }, { content: 'b', status: 'in_progress' }, { content: 'c', status: 'pending' }]).map((s) => s.status)).toEqual(['done', 'running', 'pending'])
  })

  it('nests the bars of a run under the step they belong to', () => {
    const bar = (path: string, kind: WaterfallBar['kind'], startMs: number, status: WaterfallBar['status'] = 'succeeded'): WaterfallBar => ({ path, title: path, kind, status, depth: path.split('/').length - 1, startMs, durationMs: 1000, tokens: 0, costUsd: undefined, left: 0, width: 1 })
    const spans = barsToSpans([bar('loop', 'loop', 0), bar('loop/review', 'review', 0), bar('loop/fix', 'refine', 1000, 'failed'), bar('cmd', 'command', 2000)])
    expect(spans.map((s) => s.id)).toEqual(['loop', 'cmd'])
    expect(spans[0]?.kind).toBe('agent')
    expect(spans[0]?.children?.map((s) => s.id)).toEqual(['loop/review', 'loop/fix'])
    expect(spans[0]?.children?.[1]?.error).toBe(true)
    expect(spans[1]?.kind).toBe('tool')
  })
})
