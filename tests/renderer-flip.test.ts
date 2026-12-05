import { describe, expect, it } from 'vitest'
import { flipDeltas, type Point } from '../src/renderer/src/lib/flip'

const at = (entries: Record<string, [number, number]>): Map<string, Point> =>
  new Map(Object.entries(entries).map(([key, [x, y]]) => [key, { x, y }]))

describe('flipDeltas', () => {
  it('reports how far a row has to travel back to where it was', () => {
    const moved = flipDeltas(at({ a: [0, 0], b: [0, 40] }), at({ a: [0, 40], b: [0, 0] }))
    expect(moved.get('a')).toEqual({ x: 0, y: -40 })
    expect(moved.get('b')).toEqual({ x: 0, y: 40 })
  })

  it('leaves out rows that did not move or are new', () => {
    const moved = flipDeltas(at({ a: [0, 0], b: [0, 40] }), at({ a: [0, 0.2], b: [0, 40], c: [0, 80] }))
    expect(moved.size).toBe(0)
  })

  it('ignores rows that went away', () => {
    expect(flipDeltas(at({ a: [0, 0], gone: [0, 40] }), at({ a: [0, 0] })).size).toBe(0)
  })
})
