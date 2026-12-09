import { beforeEach, describe, expect, it } from 'vitest'
import { toast, useToasts, visibleToasts } from '../src/renderer/src/state/toasts'

describe('toasts', () => {
  beforeEach(() => useToasts.setState({ toasts: [] }))

  it('shows the newest three and counts the rest, unless the stack is open', () => {
    const list = [1, 2, 3, 4, 5]
    expect(visibleToasts(list, false)).toEqual({ shown: [3, 4, 5], hidden: 2 })
    expect(visibleToasts(list, true)).toEqual({ shown: list, hidden: 0 })
    expect(visibleToasts([1, 2], false)).toEqual({ shown: [1, 2], hidden: 0 })
  })

  it('keeps errors and loading until dismissed, and times the rest', () => {
    toast.error('Broke')
    toast.success('Saved')
    const [error, success] = useToasts.getState().toasts
    expect(error?.durationMs).toBeUndefined()
    expect(success?.durationMs).toBe(4000)
  })

  it('restarts a repeated toast instead of stacking it', () => {
    toast.info('Same')
    toast.info('Same')
    const all = useToasts.getState().toasts
    expect(all).toHaveLength(1)
    expect(all[0]?.version).toBe(1)
  })

  it('merges toasts of one group into a counting toast with the latest message', () => {
    const title = (n: number): string => (n === 1 ? 'Skill trusted' : `${n} skills trusted`)
    const first = toast.successGrouped('skill-trust', title, 'retro · a')
    toast.successGrouped('skill-trust', title, 'research · b')
    const last = toast.successGrouped('skill-trust', title, 'setup · c')
    const all = useToasts.getState().toasts
    expect(last).toBe(first)
    expect(all).toHaveLength(1)
    expect(all[0]).toMatchObject({ title: '3 skills trusted', message: 'setup · c', count: 3, version: 2 })
  })

  it('counts a batch by its size', () => {
    const title = (n: number): string => `${n} skills trusted`
    toast.successGrouped('t', title, 'one', 1)
    toast.successGrouped('t', title, 'five more', 5)
    expect(useToasts.getState().toasts[0]).toMatchObject({ title: '6 skills trusted', count: 6 })
  })

  it('does not merge a group with another kind or group', () => {
    toast.successGrouped('a', () => 'A', 'x')
    toast.successGrouped('b', () => 'B', 'x')
    toast.error('A')
    expect(useToasts.getState().toasts).toHaveLength(3)
  })

  it('turns one loading toast into the result in place', async () => {
    const value = await toast.promise(Promise.resolve(3), { loading: 'Saving', success: (n) => `Saved ${n}` })
    expect(value).toBe(3)
    const [only] = useToasts.getState().toasts
    expect(only).toMatchObject({ kind: 'success', title: 'Saved 3', durationMs: 4000 })
  })

  it('turns it into an error that stays, and rethrows', async () => {
    await expect(toast.promise(Promise.reject(new Error('disk full')), { loading: 'Saving', success: 'Saved', error: 'Could not save' })).rejects.toThrow('disk full')
    const [only] = useToasts.getState().toasts
    expect(only).toMatchObject({ kind: 'error', title: 'Could not save', message: 'disk full' })
    expect(only?.durationMs).toBeUndefined()
  })
})
