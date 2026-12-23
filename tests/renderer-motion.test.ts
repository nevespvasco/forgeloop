import { describe, expect, it } from 'vitest'
import { formatElapsed } from '../src/renderer/src/lib/clock'
import { enterFrom } from '../src/renderer/src/lib/pageEnter'

describe('the move between pages', () => {
  it('comes from the side the page lies on in the sidebar', () => {
    expect(enterFrom('home', 'settings')).toBe(1)
    expect(enterFrom('settings', 'home')).toBe(-1)
    expect(enterFrom('factories', 'factory')).toBe(1)
    expect(enterFrom('factory', 'factories')).toBe(-1)
    expect(enterFrom('factory', 'factory')).toBe(1)
  })
})

describe('motion helpers', () => {
  it('formats elapsed time without a blank first second', () => {
    expect(formatElapsed(0)).toBe('<1s')
    expect(formatElapsed(7_400)).toBe('7s')
    expect(formatElapsed(83_000)).toBe('1m 23s')
    expect(formatElapsed(3_700_000)).toBe('1h 1m')
    expect(formatElapsed(-5)).toBe('<1s')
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
