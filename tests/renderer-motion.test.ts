import { describe, expect, it } from 'vitest'
import { formatElapsed } from '../src/renderer/src/lib/clock'
import { easeOutCubic, tweenValue } from '../src/renderer/src/lib/numberTween'

describe('motion helpers', () => {
  it('formats elapsed time without a blank first second', () => {
    expect(formatElapsed(0)).toBe('<1s')
    expect(formatElapsed(7_400)).toBe('7s')
    expect(formatElapsed(83_000)).toBe('1m 23s')
    expect(formatElapsed(3_700_000)).toBe('1h 1m')
    expect(formatElapsed(-5)).toBe('<1s')
  })

  it('tweens between values and clamps progress', () => {
    expect(tweenValue(0, 100, 0)).toBe(0)
    expect(tweenValue(0, 100, 0.5)).toBe(50)
    expect(tweenValue(0, 100, 2)).toBe(100)
    expect(tweenValue(0, 1, 0.333, 2)).toBe(0.33)
    expect(easeOutCubic(0)).toBe(0)
    expect(easeOutCubic(1)).toBe(1)
  })
})

import { mergeLeaving } from '../src/renderer/src/lib/presence'

describe('mergeLeaving', () => {
  const key = (s: { id: string }): string => s.id
  const a = { id: 'a' }, b = { id: 'b' }, c = { id: 'c' }

  it('keeps a removed item in its place, flagged as leaving', () => {
    const before = [a, b, c].map((item) => ({ item, leaving: false }))
    const after = mergeLeaving(before, [a, c], key)
    expect(after.map((p) => [p.item.id, p.leaving])).toEqual([['a', false], ['b', true], ['c', false]])
  })

  it('puts a leaving first item back at the front and adds new items normally', () => {
    const before = [a, b].map((item) => ({ item, leaving: false }))
    const after = mergeLeaving(before, [b, c], key)
    expect(after.map((p) => p.item.id)).toEqual(['a', 'b', 'c'])
    expect(after[0]?.leaving).toBe(true)
    expect(after[2]?.leaving).toBe(false)
  })

  it('returns only the live items when nothing left', () => {
    const before = [a].map((item) => ({ item, leaving: false }))
    expect(mergeLeaving(before, [a], key)).toEqual([{ item: a, leaving: false }])
  })
})

import { parseRatings, toggleRating } from '../src/renderer/src/lib/ratings'

describe('ratings', () => {
  it('parses defensively', () => {
    expect(parseRatings(null)).toEqual({})
    expect(parseRatings('not json')).toEqual({})
    expect(parseRatings('[1]')).toEqual({})
    expect(parseRatings('{"a":"up","b":"sideways","c":"down"}')).toEqual({ a: 'up', c: 'down' })
  })
  it('sets, flips and clears', () => {
    const one = toggleRating({}, 'a', 'up')
    expect(one).toEqual({ a: 'up' })
    expect(toggleRating(one, 'a', 'down')).toEqual({ a: 'down' })
    expect(toggleRating(one, 'a', 'up')).toEqual({})
  })
  it('keeps at most 500, newest last', () => {
    let r: Record<string, 'up' | 'down'> = {}
    for (let i = 0; i < 510; i++) r = toggleRating(r, `k${i}`, 'up')
    expect(Object.keys(r)).toHaveLength(500)
    expect(r['k509']).toBe('up')
    expect(r['k0']).toBeUndefined()
  })
})
