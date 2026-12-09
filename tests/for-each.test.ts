import { describe, expect, it } from 'vitest'
import { effectiveLimits, forEachEnabled, forEachGateText, itemLabel, parseItemList } from '../src/shared/for-each'
import { forEachAskAbove, guardedPolicy, supervisedPolicy, autonomousPolicy } from '../src/shared/autonomy-helpers'
import { decide } from '../src/core/policy/decide'

describe('parseItemList', () => {
  it('reads a JSON array inside prose and fences, strings or objects', () => {
    expect(parseItemList('Here:\n```json\n["a", "b"]\n```', 10).items).toEqual(['a', 'b'])
    expect(parseItemList('[{"title":"T1"},{"path":"src/x.ts"},{"other":1}]', 10).items).toEqual(['T1', 'src/x.ts', '{"other":1}'])
    expect(parseItemList('["a [b]", "c"]', 10).items).toEqual(['a [b]', 'c'])
  })
  it('falls back to list lines and ignores other text', () => {
    expect(parseItemList('Intro\n- one\n* two\n1. three\n2) four\n- [ ] five\nnot an item', 10).items).toEqual(['one', 'two', 'three', 'four', 'five'])
  })
  it('drops empties and repeats, strips control characters, cuts long items and caps the list', () => {
    const r = parseItemList(JSON.stringify(['a', '', 'a', 'b\u0007', 'x'.repeat(3000), 'c', 'd']), 3)
    expect(r.items).toEqual(['a', 'b', 'x'.repeat(2000)])
    expect(r.dropped).toBe(2)
    expect(parseItemList('nothing', 5)).toEqual({ items: [], dropped: 0 })
    expect(parseItemList('[broken', 5).items).toEqual([])
  })
  it('labels and gate text', () => {
    expect(itemLabel('first line\nsecond')).toBe('first line')
    expect(forEachGateText(['a', 'b'], 2, 1)).toMatch(/2 times.*up to 2 at a time[\s\S]*1\. a[\s\S]*1 more item was left out/)
  })
})

describe('switches and limits', () => {
  it('follows the factory over the app default, off when neither says on', () => {
    const on = { forEach: { enabled: true, maxItems: 20, maxConcurrency: 3 } }
    const off = { forEach: { enabled: false, maxItems: 20, maxConcurrency: 3 } }
    expect(forEachEnabled({}, undefined)).toBe(false)
    expect(forEachEnabled({ forEach: 'inherit' }, off)).toBe(false)
    expect(forEachEnabled({ forEach: 'inherit' }, on)).toBe(true)
    expect(forEachEnabled({ forEach: 'on' }, off)).toBe(true)
    expect(forEachEnabled({ forEach: 'off' }, on)).toBe(false)
  })
  it('keeps a step under the app caps and the hard caps', () => {
    expect(effectiveLimits({ maxItems: 40, concurrency: 8 }, { forEach: { enabled: true, maxItems: 20, maxConcurrency: 3 } })).toEqual({ maxItems: 20, concurrency: 3 })
    expect(effectiveLimits(undefined, undefined)).toEqual({ maxItems: 10, concurrency: 3 })
  })
})

describe('the for-each policy question', () => {
  const ctx = (policy = supervisedPolicy(), attended = true) => ({ policy, attended, allowEdits: true })
  it('asks under supervised, lets small lists through under guarded and larger under autonomous', () => {
    expect(forEachAskAbove(supervisedPolicy())).toBe(0)
    expect(decide({ kind: 'for-each', count: 1, concurrency: 1 }, ctx()).verdict).toBe('ask')
    expect(decide({ kind: 'for-each', count: 5, concurrency: 3 }, ctx(guardedPolicy())).verdict).toBe('allow')
    expect(decide({ kind: 'for-each', count: 6, concurrency: 3 }, ctx(guardedPolicy())).verdict).toBe('ask')
    expect(decide({ kind: 'for-each', count: 50, concurrency: 3 }, ctx(autonomousPolicy())).verdict).toBe('allow')
    expect(decide({ kind: 'for-each', count: 2, concurrency: 1 }, ctx({ ...supervisedPolicy(), forEach: { askAbove: 3 } })).verdict).toBe('allow')
  })
  it('turns a question into a refusal when nobody is there', () => {
    expect(decide({ kind: 'for-each', count: 1, concurrency: 1 }, ctx(supervisedPolicy(), false))).toMatchObject({ verdict: 'deny', ruleId: 'unattended.for-each.above-limit' })
  })
})
