import { describe, expect, it } from 'vitest'
import type { AutopilotRecord } from '../src/shared/autopilot'
import { autopilotActive, autopilotNeedsYou, filterComplete, AUTOPILOT_STATE } from '../src/renderer/src/lib/autopilot'

const rec = (state: AutopilotRecord['state'], updatedAt: number, title = state): AutopilotRecord =>
  ({ projectId: 'p', ref: { source: 'notion', pageId: 'a'.repeat(32) }, title, state, categories: [], createdAt: 1, updatedAt }) as AutopilotRecord

describe('autopilot in the renderer', () => {
  it('names every state and only asks for a person when it stopped', () => {
    expect(Object.keys(AUTOPILOT_STATE).sort()).toEqual(['failed', 'gave-up', 'green', 'not-good-enough', 'running', 'waiting-checks'])
    const stuck = autopilotNeedsYou([rec('running', 5), rec('failed', 1), rec('green', 9), rec('not-good-enough', 3), rec('gave-up', 2)])
    expect(stuck.map((r) => r.state)).toEqual(['not-good-enough', 'gave-up', 'failed'])
  })
  it('finds the task in progress', () => {
    expect(autopilotActive([rec('green', 1), rec('waiting-checks', 2)])?.state).toBe('waiting-checks')
    expect(autopilotActive([rec('failed', 1)])).toBeUndefined()
  })
  it('wants the whole filter and a factory before it offers to switch on', () => {
    const base = { enabled: false, source: 'notion' as const, intervalMinutes: 30 }
    expect(filterComplete(base)).toBe(false)
    const notion = { assigneeProperty: 'Owner', assigneeUserId: 'u'.repeat(32), statusProperty: 'Status', readyValues: ['Ready'] }
    expect(filterComplete({ ...base, notion })).toBe(false)
    expect(filterComplete({ ...base, notion, factoryId: 'f' })).toBe(true)
    expect(filterComplete({ ...base, notion: { ...notion, readyValues: [] }, factoryId: 'f' })).toBe(false)
  })
})
