import { describe, expect, it, vi } from 'vitest'
import { toastEntries, type ToastSource } from '../src/renderer/src/lib/toastEntries'

const toast = (patch: Partial<ToastSource> & { id: number }): ToastSource => ({ kind: 'info', title: `t${patch.id}`, version: 0, ...patch })

describe('toast entries (ADR-0084)', () => {
  it('puts the newest first, because the kit stacks the first one in front', () => {
    expect(toastEntries([toast({ id: 1 }), toast({ id: 2 }), toast({ id: 3 })]).map((e) => e.id)).toEqual(['3', '2', '1'])
  })

  it('maps the message to the description and the version to the revision', () => {
    const [entry] = toastEntries([toast({ id: 4, kind: 'warning', title: 'Slow', message: 'It took 9s', version: 3 })])
    expect(entry).toMatchObject({ id: '4', type: 'warning', title: 'Slow', description: 'It took 9s', rev: 3 })
  })

  it('keeps a toast without a lifetime until it is dismissed, and a timed one for its time', () => {
    const [kept, timed] = toastEntries([toast({ id: 1, durationMs: 4000 }), toast({ id: 2, kind: 'error' })]).reverse()
    expect(kept?.duration).toBe(4000)
    expect(timed?.duration).toBe(Number.POSITIVE_INFINITY)
  })

  it('turns an action into the kit\'s onClick', () => {
    const run = vi.fn()
    const [entry] = toastEntries([toast({ id: 5, action: { label: 'Undo', run } })])
    entry?.action?.onClick()
    expect(entry?.action?.label).toBe('Undo')
    expect(run).toHaveBeenCalledOnce()
  })

  it('leaves out what a toast does not have', () => {
    const [entry] = toastEntries([toast({ id: 6 })])
    expect(Object.keys(entry ?? {}).sort()).toEqual(['duration', 'id', 'rev', 'title', 'type'])
  })
})
