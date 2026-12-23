import { expect, it, vi } from 'vitest'

const setUnsaved = vi.fn()
vi.mock('../src/editions/autopilot/renderer/src/api', () => ({ api: { setUnsaved: (kinds: string[]) => setUnsaved(kinds) } }))

const { holdUnsaved } = await import('../src/editions/autopilot/renderer/src/lib/unsaved')

it('tells the main process what is unsaved, once per change, until the last form of a kind lets go (ADR-0179)', () => {
  const key = holdUnsaved('provider')
  const setup = holdUnsaved('project')
  const variable = holdUnsaved('project')
  expect(setUnsaved.mock.calls.map(([kinds]) => kinds)).toEqual([['provider'], ['project', 'provider']])
  setup()
  setup()
  expect(setUnsaved).toHaveBeenCalledTimes(2)
  variable()
  expect(setUnsaved).toHaveBeenLastCalledWith(['provider'])
  key()
  expect(setUnsaved).toHaveBeenLastCalledWith([])
})
