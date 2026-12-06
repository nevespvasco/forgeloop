import { describe, expect, it } from 'vitest'
import type { Step } from '@shared/domain'
import { dropIndex, dropMarker, FLOW, flowSiblings, layoutFlow, truncateText } from '../src/renderer/src/lib/flowLayout'
import { moveWithin } from '../src/renderer/src/lib/steps'

const base = { prompt: '', system: '', gate: 'none', remember: false, disabled: false } as const
const step = (id: string, extra: Partial<Step> = {}): Step => ({ ...base, id, title: id.toUpperCase(), kind: 'custom', ...extra })

describe('layoutFlow', () => {
  it('lays a sequence out top to bottom on one centre line with Start and End', () => {
    const layout = layoutFlow([step('a'), step('b'), step('c')])
    const ids = layout.nodes.map((n) => n.id)
    expect(ids).toEqual(['start', 'n:a', 'n:b', 'n:c', 'end'])
    const centres = new Set(layout.nodes.map((n) => n.x + n.w / 2))
    expect(centres.size).toBe(1)
    const ys = layout.nodes.map((n) => n.y)
    expect([...ys].sort((x, y) => x - y)).toEqual(ys)
    // One edge between every consecutive pair.
    expect(layout.edges.filter((e) => e.kind === 'flow')).toHaveLength(4)
    expect(layout.edges.every((e) => e.points.length >= 2)).toBe(true)
  })

  it('never overlaps nodes vertically', () => {
    const layout = layoutFlow([step('a'), step('l', { kind: 'loop', maxIterations: 2, steps: [step('x'), step('y')] }), step('p', { kind: 'parallel', steps: [step('q'), step('r')] }), step('z')])
    const main = layout.nodes.filter((n) => n.kind !== 'fork' && n.kind !== 'join')
    const sorted = [...main].sort((p, q) => p.y - q.y || p.x - q.x)
    for (let i = 1; i < sorted.length; i++) {
      const prev = sorted[i - 1]!
      const next = sorted[i]!
      const sameRow = Math.abs(prev.y - next.y) < 1
      if (!sameRow) expect(next.y).toBeGreaterThanOrEqual(prev.y + prev.h)
    }
  })

  it('draws a loop as a box around its body with a labelled back edge', () => {
    const layout = layoutFlow([step('l', { kind: 'loop', title: 'Polish', maxIterations: 4, stopWhen: 'LGTM', steps: [step('rev'), step('fix')] })])
    const box = layout.boxes.find((b) => b.kind === 'loop')!
    expect(box.title).toBe('Polish')
    expect(box.subtitle).toContain('4×')
    expect(box.subtitle).toContain('LGTM')
    for (const id of ['n:rev', 'n:fix']) {
      const n = layout.nodes.find((x) => x.id === id)!
      expect(n.x).toBeGreaterThanOrEqual(box.x)
      expect(n.x + n.w).toBeLessThanOrEqual(box.x + box.w)
      expect(n.y).toBeGreaterThanOrEqual(box.y)
      expect(n.y + n.h).toBeLessThanOrEqual(box.y + box.h)
    }
    const back = layout.edges.find((e) => e.kind === 'back')!
    expect(back.label).toEqual(['up to 4×', 'stop: LGTM'])
    // The back edge starts at the last body node and returns above it, to the first.
    const first = layout.nodes.find((n) => n.id === 'n:rev')!
    const last = layout.nodes.find((n) => n.id === 'n:fix')!
    expect(back.points[0]!.y).toBeGreaterThan(last.y)
    expect(back.points[back.points.length - 1]!.y).toBeLessThan(first.y + first.h)
    expect(back.points[0]!.y).toBeGreaterThan(back.points[back.points.length - 1]!.y)
    expect(box.x + box.w).toBeLessThanOrEqual(layout.width)
  })

  it('handles a loop with a single body step and an empty loop', () => {
    const one = layoutFlow([step('l', { kind: 'loop', steps: [step('x')] })])
    const back = one.edges.find((e) => e.kind === 'back')!
    expect(back.points[0]!.y).not.toBe(back.points[back.points.length - 1]!.y)
    const empty = layoutFlow([step('l', { kind: 'loop', steps: [] })])
    expect(empty.edges.some((e) => e.kind === 'back')).toBe(false)
    expect(empty.boxes).toHaveLength(1)
  })

  it('stacks parallel branches between a fork and a join', () => {
    const layout = layoutFlow([step('a'), step('p', { kind: 'parallel', title: 'Checks', steps: [step('x'), step('y'), step('z')] }), step('b')])
    const kids = ['n:x', 'n:y', 'n:z'].map((id) => layout.nodes.find((n) => n.id === id)!)
    expect(new Set(kids.map((k) => k.y)).size).toBe(1)
    expect(kids[0]!.x + kids[0]!.w).toBeLessThan(kids[1]!.x)
    expect(kids[1]!.x + kids[1]!.w).toBeLessThan(kids[2]!.x)
    const fork = layout.nodes.find((n) => n.kind === 'fork')!
    const join = layout.nodes.find((n) => n.kind === 'join')!
    expect(fork.y).toBeLessThan(kids[0]!.y)
    expect(join.y).toBeGreaterThan(kids[0]!.y + kids[0]!.h)
    expect(layout.edges.filter((e) => e.kind === 'fork')).toHaveLength(3)
    expect(layout.edges.filter((e) => e.kind === 'join')).toHaveLength(3)
    const box = layout.boxes.find((b) => b.kind === 'parallel')!
    expect(box.subtitle).toBe('3 in parallel')
    // Main flow continues from the join, centred under the group.
    const b = layout.nodes.find((n) => n.id === 'n:b')!
    expect(b.y).toBeGreaterThan(join.y)
    expect(layout.width).toBeGreaterThanOrEqual(box.x + box.w)
    expect(box.x).toBeGreaterThanOrEqual(0)
  })

  it('marks conditions with a labelled badge and keeps command / disabled state', () => {
    const layout = layoutFlow([
      step('a'),
      step('fix', { title: 'Fix', when: { source: 'a', op: 'contains', value: 'FAIL' } }),
      step('t', { kind: 'command', command: 'npm test -- --run\nsecond line', disabled: true })
    ])
    expect(layout.badges).toHaveLength(1)
    expect(layout.badges[0]!.fullLabel).toBe('A contains “FAIL”')
    const fix = layout.nodes.find((n) => n.id === 'n:fix')!
    expect(layout.badges[0]!.y).toBeLessThan(fix.y)
    const cmd = layout.nodes.find((n) => n.id === 'n:t')!
    expect(cmd.kind).toBe('command')
    expect(cmd.disabled).toBe(true)
    expect(cmd.subtitle).toBe('$ npm test -- --run')
  })

  it('truncates long titles but keeps the full text for tooltips', () => {
    const long = 'A very long step title that would never fit inside a node of this width'
    const layout = layoutFlow([step('a', { title: long })])
    const node = layout.nodes.find((n) => n.id === 'n:a')!
    expect(node.title.length).toBeLessThanOrEqual(26)
    expect(node.title.endsWith('…')).toBe(true)
    expect(node.fullTitle).toBe(long)
  })

  it('scales to many steps and is empty-safe', () => {
    const many = layoutFlow(Array.from({ length: 80 }, (_, i) => step(`s${i}`)))
    expect(many.nodes).toHaveLength(82)
    expect(many.height).toBeGreaterThan(80 * (FLOW.nodeH + FLOW.gapY))
    const none = layoutFlow([])
    expect(none.nodes.map((n) => n.id)).toEqual(['start', 'end'])
    expect(none.edges).toHaveLength(1)
    expect(none.height).toBeGreaterThan(0)
  })

  it('keeps every drawn element inside the reported size', () => {
    const layout = layoutFlow([step('l', { kind: 'loop', steps: [step('x', { when: { source: 'previous', op: 'matches', value: '^ok' } })] }), step('p', { kind: 'parallel', steps: [step('q'), step('r')] })])
    for (const n of layout.nodes) {
      expect(n.x).toBeGreaterThanOrEqual(0)
      expect(n.x + n.w).toBeLessThanOrEqual(layout.width)
      expect(n.y + n.h).toBeLessThanOrEqual(layout.height)
    }
    for (const e of layout.edges) for (const p of e.points) expect(p.x).toBeLessThanOrEqual(layout.width)
  })
})

describe('truncateText', () => {
  it('collapses whitespace and adds an ellipsis only when needed', () => {
    expect(truncateText('a   b\nc', 20)).toBe('a b c')
    expect(truncateText('abcdefghij', 5)).toBe('abcd…')
  })
})

describe('add slot', () => {
  it('sits between the last step and End, joined by edges', () => {
    const layout = layoutFlow([step('a'), step('b')], { addSlot: true })
    const slot = layout.addSlot
    expect(slot).toBeDefined()
    const b = layout.nodes.find((n) => n.id === 'n:b')!
    const end = layout.nodes.find((n) => n.id === 'end')!
    expect(slot!.y).toBeGreaterThan(b.y + b.h)
    expect(slot!.y + slot!.h).toBeLessThan(end.y)
    expect(layout.edges.filter((e) => e.kind === 'flow')).toHaveLength(4)
  })
  it('works with no steps and is absent by default', () => {
    expect(layoutFlow([], { addSlot: true }).addSlot).toBeDefined()
    expect(layoutFlow([step('a')]).addSlot).toBeUndefined()
  })
})

describe('siblings and drops', () => {
  const nested = [step('a'), step('loop', { kind: 'loop', steps: [step('x'), step('y')] }), step('par', { kind: 'parallel', steps: [step('p'), step('q')] })]
  it('groups nodes and boxes by owner, in list order', () => {
    const layout = layoutFlow(nested)
    expect(flowSiblings(layout, null).map((r) => r.stepId)).toEqual(['a', 'loop', 'par'])
    expect(flowSiblings(layout, 'loop').map((r) => r.stepId)).toEqual(['x', 'y'])
    expect(flowSiblings(layout, 'par').map((r) => r.stepId)).toEqual(['p', 'q'])
  })
  it('picks the target index from the other siblings', () => {
    const centres = [10, 20, 30]
    expect(dropIndex(centres, 0, 1)).toBe(0)
    expect(dropIndex(centres, 100, 0)).toBe(2)
    expect(dropIndex(centres, 25, 0)).toBe(1)
    expect(dropIndex(centres, 22, 1)).toBe(1) // stays put
  })
  it('puts the marker before the next sibling or after the last', () => {
    const rects = [0, 1, 2].map((i) => ({ x: 0, y: i * 100, w: 50, h: 50 }))
    expect(dropMarker(rects, 2, 0, 'y')?.y1).toBeLessThan(0 + 1)
    expect(dropMarker(rects, 0, 2, 'y')?.y1).toBeGreaterThan(150)
    expect(dropMarker(rects, 0, 1, 'x')).toMatchObject({ y1: 0, y2: 50 })
  })
})

describe('moveWithin', () => {
  const list = [step('a'), step('loop', { kind: 'loop', steps: [step('x'), step('y')] }), step('c')]
  const ids = (steps: Step[]) => steps.map((s) => s.id)
  it('reorders the top level', () => expect(ids(moveWithin(list, null, 0, 2))).toEqual(['loop', 'c', 'a']))
  it('reorders inside a body without touching the rest', () => {
    const next = moveWithin(list, 'loop', 0, 1)
    expect(ids(next)).toEqual(['a', 'loop', 'c'])
    expect(ids(next[1]!.steps!)).toEqual(['y', 'x'])
  })
  it('ignores an unknown parent and out-of-range targets', () => {
    expect(ids(moveWithin(list, 'nope', 0, 1))).toEqual(['a', 'loop', 'c'])
    expect(ids(moveWithin(list, null, 0, 9))).toEqual(['a', 'loop', 'c'])
  })
})
