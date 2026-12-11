import { describe, expect, it } from 'vitest'
import type { Factory, Run } from '../src/shared/domain'
import type { FollowUp } from '../src/shared/follow-ups'
import { chooseFollowUpFactory, followUpStatus, followUpTask, followUpsLabel, issueRepoOf, openFollowUpCount } from '../src/renderer/src/lib/followUps'

const fu = (extra: Partial<FollowUp> = {}): FollowUp => ({ id: 'fu1', title: 'Add a test', detail: 'For the parser.', ...extra })
const fac = (id: string, extra: Partial<Factory> = {}): Factory => ({ id, name: id, projectId: 'p1', ...extra }) as Factory

describe('follow-up helpers for the screens (ADR-0084)', () => {
  it('says what state a follow-up is in', () => {
    expect(followUpStatus(fu())).toBe('open')
    expect(followUpStatus(fu({ startedRunId: 'r2' }))).toBe('started')
    expect(followUpStatus(fu({ dismissedAt: 5 }))).toBe('dismissed')
  })

  it('turns a follow-up into the text of a task: title, then detail when there is one', () => {
    expect(followUpTask(fu())).toBe('Add a test\n\nFor the parser.')
    expect(followUpTask(fu({ detail: '' }))).toBe('Add a test')
  })

  it('counts and names the open ones', () => {
    expect(openFollowUpCount([fu(), fu({ id: 'fu2', dismissedAt: 1 }), fu({ id: 'fu3', startedRunId: 'r' })])).toBe(1)
    expect(followUpsLabel(0)).toBe('No follow-ups')
    expect(followUpsLabel(1)).toBe('1 follow-up')
    expect(followUpsLabel(3)).toBe('3 follow-ups')
  })

  it('offers only factories of the run’s project, the run’s own one first, never an archived one', () => {
    const factories = [fac('a'), fac('b', { projectId: 'p2' }), fac('c'), fac('d', { archivedAt: 9 })]
    expect(chooseFollowUpFactory(factories, 'p1', 'c')).toEqual({ options: [factories[2], factories[0]], chosen: 'c' })
    // The run's own factory is gone: the first of the project is suggested.
    expect(chooseFollowUpFactory(factories, 'p1', 'gone')).toEqual({ options: [factories[0], factories[2]], chosen: 'a' })
    expect(chooseFollowUpFactory(factories, 'p9', 'a')).toEqual({ options: [], chosen: undefined })
  })

  it('guesses the repository of an issue from the run, and asks when it cannot', () => {
    const origin = { ref: { source: 'github', repo: 'acme/api', number: 3, kind: 'issue' }, title: 't', url: 'u' }
    const opened = { pullRequest: { plan: { repo: 'acme/web' } } }
    expect(issueRepoOf({ origin, stepRuns: [{}] } as unknown as Run)).toBe('acme/api')
    expect(issueRepoOf({ stepRuns: [{}, opened] } as unknown as Run)).toBe('acme/web')
    expect(issueRepoOf({ origin: { ...origin, ref: { source: 'notion', pageId: 'p' } }, stepRuns: [] } as unknown as Run)).toBeUndefined()
  })
})
