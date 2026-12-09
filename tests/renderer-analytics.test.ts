import { describe, expect, it } from 'vitest'
import { change, dailySeries, formatChange, groupRuns, splitPeriods, startOfDay, topN, totalsOf } from '../src/renderer/src/lib/analytics'

const DAY = 86_400_000
const NOW = new Date(2026, 5, 15, 12).getTime()
const run = (over: Record<string, unknown>) => ({ id: 'r', factoryId: 'f1', factoryName: 'One', status: 'succeeded', startedAt: NOW, finishedAt: NOW + 1000, input: '', stepCount: 1, models: ['A · x'], usage: { inputTokens: 10, outputTokens: 5, costUsd: 1 }, ...over }) as never

describe('analytics', () => {
  it('totals count unpriced runs in tokens but not in cost', () => {
    const t = totalsOf([run({}), run({ usage: { inputTokens: 100, outputTokens: 0 } })])
    expect(t).toMatchObject({ runs: 2, tokens: 115, costUsd: 1, pricedRuns: 1, durationMs: 2000 })
  })

  it('splits the period from the one before it', () => {
    const runs = [run({ startedAt: NOW }), run({ startedAt: NOW - 8 * DAY }), run({ startedAt: NOW - 20 * DAY })]
    const { current, previous } = splitPeriods(runs, '7d', NOW)
    expect(current).toHaveLength(1)
    expect(previous).toHaveLength(1)
  })

  it('draws one point per day, empty days included', () => {
    const s = dailySeries([run({ startedAt: NOW }), run({ startedAt: NOW - 2 * DAY })], '7d', NOW)
    expect(s).toHaveLength(7)
    expect(s[6]?.runs).toBe(1)
    expect(s[4]?.runs).toBe(1)
    expect(s[5]?.runs).toBe(0)
    expect(s[6]?.day).toBe(startOfDay(NOW))
  })

  it('groups by factory and shares a multi-model run evenly', () => {
    const runs = [run({ factoryId: 'f1' }), run({ factoryId: 'f2', factoryName: 'Two', usage: { inputTokens: 1, outputTokens: 1, costUsd: 5 } })]
    expect(groupRuns(runs, 'factory', () => '').map((g) => g.key)).toEqual(['f2', 'f1'])
    const multi = groupRuns([run({ models: ['A', 'B'], usage: { inputTokens: 10, outputTokens: 10, costUsd: 2 } })], 'model', () => '')
    expect(multi.map((g) => [g.key, g.costUsd, g.tokens])).toEqual([['A', 1, 10], ['B', 1, 10]])
  })

  it('names runs without a project and folds the tail into Other', () => {
    const g = groupRuns([run({}), run({ projectId: 'p' })], 'project', (id) => (id ? 'Proj' : 'No project'))
    expect(g.map((x) => x.label).sort()).toEqual(['No project', 'Proj'])
    const many = groupRuns([1, 2, 3, 4].map((n) => run({ factoryId: `f${n}`, factoryName: `F${n}`, usage: { inputTokens: n, outputTokens: 0, costUsd: n } })), 'factory', () => '')
    const top = topN(many, 2)
    expect(top.map((x) => x.label)).toEqual(['F4', 'F3', 'Other (2)'])
    expect(top[2]?.costUsd).toBe(3)
  })

  it('formats change', () => {
    expect(change(150, 100)).toBe(0.5)
    expect(change(1, 0)).toBeUndefined()
    expect(formatChange(0.5, true)).toBe('+50%')
    expect(formatChange(-0.054, true)).toBe('−5%')
    expect(formatChange(0, true)).toBe('no change')
    expect(formatChange(undefined, true)).toBe('new')
    expect(formatChange(undefined, false)).toBe('–')
  })
})

import { addView, describeFilters, parseViews, removeView } from '../src/renderer/src/lib/savedViews'

describe('saved views', () => {
  const base = { query: '', status: '' as const, factoryId: '', projectId: '', archived: 'hide' as const }
  it('parses defensively and drops what is not a view', () => {
    expect(parseViews(null)).toEqual([])
    expect(parseViews('{"a":1}')).toEqual([])
    const v = parseViews('[{"id":"a","name":"X","status":"bogus","archived":"weird","query":5},{"id":"","name":"no id"},7]')
    expect(v).toEqual([{ id: 'a', name: 'X', query: '', status: '', factoryId: '', projectId: '', archived: 'hide' }])
  })
  it('replaces a view with the same filters and keeps at most 12', () => {
    let views = addView([], { ...base, id: '1', name: 'one', status: 'failed' })
    views = addView(views, { ...base, id: '2', name: 'again', status: 'failed' })
    expect(views.map((v) => v.id)).toEqual(['2'])
    for (let i = 0; i < 20; i++) views = addView(views, { ...base, id: `n${i}`, name: `n${i}`, query: `q${i}` })
    expect(views).toHaveLength(12)
    expect(removeView(views, 'n19')).toHaveLength(11)
  })
  it('names a view from its filters', () => {
    expect(describeFilters({ ...base, status: 'awaiting-approval', factoryId: 'f', query: 'login' }, () => 'Feature builder', () => undefined)).toBe('Awaiting approval · Feature builder · “login”')
    expect(describeFilters(base, () => undefined, () => undefined)).toBe('All runs')
  })
})

import { clampWidth, parseWidth, widthAfterKey } from '../src/renderer/src/lib/splitter'

describe('splitter', () => {
  it('clamps and falls back', () => {
    expect(clampWidth(100, 300, 700, 400)).toBe(300)
    expect(clampWidth(900, 300, 700, 400)).toBe(700)
    expect(clampWidth(Number.NaN, 300, 700, 400)).toBe(400)
    expect(parseWidth(null, 300, 700, 420)).toBe(420)
    expect(parseWidth('abc', 300, 700, 420)).toBe(420)
    expect(parseWidth('9999', 300, 700, 420)).toBe(700)
  })
  it('moves with the keyboard', () => {
    expect(widthAfterKey(400, 'ArrowRight', 300, 700)).toBe(424)
    expect(widthAfterKey(310, 'ArrowLeft', 300, 700)).toBe(300)
    expect(widthAfterKey(400, 'Home', 300, 700)).toBe(300)
    expect(widthAfterKey(400, 'End', 300, 700)).toBe(700)
    expect(widthAfterKey(400, 'x', 300, 700)).toBeUndefined()
  })
})

import { placeBelow } from '../src/renderer/src/lib/placement'

describe('placeBelow', () => {
  const vp = { width: 1000, height: 600 }
  it('goes below, flips above when there is no room and stays inside the window', () => {
    expect(placeBelow({ left: 100, top: 100, width: 50, height: 20 }, { width: 200, height: 100 }, vp)).toEqual({ left: 100, top: 128 })
    expect(placeBelow({ left: 100, top: 560, width: 50, height: 20 }, { width: 200, height: 100 }, vp).top).toBe(452)
    expect(placeBelow({ left: 950, top: 100, width: 50, height: 20 }, { width: 200, height: 100 }, vp).left).toBe(792)
    expect(placeBelow({ left: -50, top: 100, width: 50, height: 20 }, { width: 200, height: 100 }, vp).left).toBe(8)
  })
})
