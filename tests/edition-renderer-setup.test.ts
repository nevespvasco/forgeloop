import { describe, expect, it } from 'vitest'
import { defaultProjectConfig, type EditionProjectConfig } from '../src/editions/autopilot/shared/types'
import { EVENT_HINT, EVENT_LABEL, FLOW_EVENTS, formIssues, issueCountByTab, leftToDo, mergeModeOf, parseBounded, projectRoute, SETUP_TABS, setMergeMode, setState, statePreview } from '../src/editions/autopilot/renderer/src/lib/setup'
import { STATE_EVENTS } from '../src/editions/autopilot/shared/types'

const base = (over: Partial<EditionProjectConfig> = {}): EditionProjectConfig => ({ ...defaultProjectConfig(), ...over })
const obsidian = (over: Partial<Extract<EditionProjectConfig['source'], { kind: 'obsidian' }>> = {}): EditionProjectConfig['source'] => ({ kind: 'obsidian', statusField: 'status', ...over })

describe('the setup form: what is missing, and in which tab', () => {
  it('a new project is missing its ready states and the state for "work started", and says where to fix each', () => {
    const issues = formIssues(base(), ['develop'])
    expect(issues).toEqual([
      { tab: 'tasks', text: 'Say which state of your tasks means "ready".' },
      { tab: 'tasks', text: 'Choose the state a task moves to when work starts.' }
    ])
  })
  it('an Obsidian source needs its vault, its folder and whose notes to take, all in the first tab', () => {
    const issues = formIssues(base({ source: obsidian(), readyStates: ['ready'], stateMap: { taken: 'in-progress' } }), ['develop'])
    expect(issues.map((i) => i.tab)).toEqual(['tasks', 'tasks', 'tasks'])
    expect(formIssues(base({ source: obsidian({ vaultId: 'v', folder: 'Tasks', assigneeField: 'assignee', assigneeValue: 'Vasco' }), readyStates: ['ready'], stateMap: { taken: 'in-progress' } }), ['develop'])).toEqual([])
  })
  it('a branch that does not exist, or one that is also a production branch, belongs to the merge tab', () => {
    const done = { readyStates: ['ready'], stateMap: { taken: 'in-progress' } }
    expect(formIssues(base({ ...done, integrationBranch: 'dev' }), ['main'])).toEqual([{ tab: 'merge', text: 'The branch "dev" does not exist yet.' }])
    expect(formIssues(base({ ...done, integrationBranch: 'main', prodBranches: ['main'] }), ['main']).map((i) => i.text)).toEqual(['The integration branch cannot be a production branch.'])
  })
  it('counts the issues of each tab for the number on its label, and every tab is there', () => {
    const counts = issueCountByTab(formIssues(base({ source: obsidian() }), []))
    expect(counts).toEqual({ tasks: 5, merge: 1, environment: 0, limits: 0, advanced: 0 })
    expect(Object.keys(counts).sort()).toEqual(SETUP_TABS.map((t) => t.id).sort())
  })
})

describe('what is left to do, as one list', () => {
  const ready = base({ readyStates: ['ready'], stateMap: { taken: 'in-progress' } })
  it('puts what stops the switch first, says nothing twice, and leads each line to its place', () => {
    const left = leftToDo('p', base({ readyStates: ['ready'] }), ['develop'], [
      { id: 'env', label: 'Every key has a value', ok: false, hint: 'Missing: A' },
      { id: 'github', label: 'GitHub is connected', ok: false, hint: 'Settings → Integrations → GitHub.' },
      { id: 'taken', label: 'The state is chosen', ok: false },
      { id: 'remote', label: 'A remote', ok: true }
    ])
    expect(left.map((l) => [l.id.split(':')[0], l.blocks])).toEqual([['form', true], ['github', true], ['env', false]])
    expect(left[0]?.to).toEqual({ view: 'projects', projectId: 'p', tab: 'tasks' })
    expect(left[1]).toMatchObject({ to: { view: 'settings', tab: 'integrations', integration: 'github' } })
    expect(left[1]?.hint).toBeUndefined()
    expect(left[2]).toMatchObject({ hint: 'Missing: A', to: { view: 'projects', tab: 'environment' } })
  })
  it('is empty when nothing is missing, and catches a skill source that is not pinned', () => {
    expect(leftToDo('p', ready, ['develop'], [])).toEqual([])
    expect(formIssues({ ...ready, skillRepos: ['a/b@main'] }, ['develop']).map((i) => i.tab)).toEqual(['advanced'])
    expect(formIssues({ ...ready, skillRepos: [`a/b@${'a'.repeat(40)}`] }, ['develop'])).toEqual([])
  })
})

describe('how changes get merged', () => {
  it('is waiting for an approval until the person chooses to merge on their own, and back', () => {
    const config = base()
    expect(mergeModeOf(config)).toBe('approval')
    const solo = setMergeMode(config, 'solo')
    expect(solo.mergeWithoutApproval).toBe(true)
    expect(mergeModeOf(solo)).toBe('solo')
    expect(setMergeMode(solo, 'approval').mergeWithoutApproval).toBe(false)
  })
  it('changes nothing else, the reviewers included', () => {
    const config = base({ reviewers: { users: ['ana'], teams: [] }, maxFixAttempts: 3 })
    expect(setMergeMode(config, 'solo')).toEqual({ ...config, mergeWithoutApproval: true })
  })
})

describe('the path of a task', () => {
  it('shows the states in the order of a task\'s life, and leaves out the ones that are empty', () => {
    const config = base({ readyStates: ['ready'], stateMap: { taken: 'in-progress', 'pr-opened': 'in-review', 'merged-integration': 'done' } })
    expect(statePreview(config)).toBe('status: ready → in-progress → in-review → done')
    expect(statePreview(base({ readyStates: ['Todo'], stateMap: { taken: 'Doing', promoted: 'Released', blocked: 'Stuck' } }))).toBe('status: Todo → Doing → Released')
  })
  it('names the status field of a note, and says "ready" while no ready state is chosen', () => {
    expect(statePreview(base({ source: obsidian({ statusField: 'estado' }), stateMap: { taken: 'a-fazer' } }))).toBe('estado: ready → a-fazer')
  })
  it('every moment has a label and a hint, and "blocked" is drawn apart from the path', () => {
    for (const event of STATE_EVENTS) {
      expect(EVENT_LABEL[event]).toBeTruthy()
      expect(EVENT_HINT[event]).toBeTruthy()
    }
    expect(FLOW_EVENTS).not.toContain('blocked')
    expect([...FLOW_EVENTS, 'blocked'].sort()).toEqual([...STATE_EVENTS].sort())
  })
  it('an empty box removes a state, and a filled one trims it', () => {
    const config = setState(base(), 'taken', '  in-progress ')
    expect(config.stateMap.taken).toBe('in-progress')
    expect(setState(config, 'taken', '   ').stateMap).toEqual({})
  })
})

describe('a number box with a range', () => {
  it('keeps the old value when the box is emptied or unreadable, instead of falling to the minimum', () => {
    expect(parseBounded('', 1, 10, 5)).toBe(5)
    expect(parseBounded('  ', 1, 10, 5)).toBe(5)
    expect(parseBounded('abc', 1, 10, 5)).toBe(5)
  })
  it('keeps what is typed inside the range and rounds it', () => {
    expect(parseBounded('7', 1, 10, 5)).toBe(7)
    expect(parseBounded('0', 1, 10, 5)).toBe(1)
    expect(parseBounded('99', 1, 10, 5)).toBe(10)
    expect(parseBounded('2.6', 0, 4, 2)).toBe(3)
    expect(parseBounded('0', 0, 4, 2)).toBe(0)
  })
})

describe('the way of a task, drawn from the project\'s settings', () => {
  const stop = (config: EditionProjectConfig, id: string) => projectRoute(config).find((s) => s.id === id)
  it('ends at production, which is never touched, and names the branches', () => {
    const way = projectRoute(base({ readyStates: ['Ready'], integrationBranch: 'develop', prodBranches: ['main', 'prod'] }))
    expect(way.map((s) => s.id)).toEqual(['source', 'branch', 'checks', 'pull-request', 'approval', 'merge', 'production'])
    expect(way.at(-1)?.text).toBe('Never touched: main, prod')
    expect(way[0]?.text).toBe('Tasks in Ready')
    expect(way[1]?.text).toBe('Cut from develop')
  })
  it('says when nobody approves, and when nothing is merged at all', () => {
    expect(stop(base(), 'approval')?.title).toBe('A person approves')
    expect(stop(base({ mergeWithoutApproval: true }), 'approval')).toMatchObject({ title: 'Nobody approves', text: 'The checks decide' })
    expect(stop(base({ mergeTrial: true }), 'merge')?.title).toBe('Nothing is merged')
    expect(stop(base({ readyStates: [] }), 'source')?.text).toBe('No ready state yet')
  })
})
