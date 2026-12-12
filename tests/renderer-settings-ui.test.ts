import { describe, expect, it } from 'vitest'
import type { IntegrationStatus } from '../src/shared/domain'
import { INTEGRATIONS, cardState, filterIntegrations, groupIntegrations, githubPermissions, githubTokenUrl } from '../src/renderer/src/lib/integrations'
import { orderProviders } from '../src/renderer/src/lib/providerOrder'

const status = (kind: 'github' | 'notion', over: Partial<IntegrationStatus> = {}): IntegrationStatus =>
  ({ kind, enabled: true, configured: true, hasSecret: true, warnings: [], detail: '', ...over }) as IntegrationStatus

describe('orderProviders', () => {
  it('puts enabled providers first and keeps the given order inside each group', () => {
    const list = [
      { id: 'a', enabled: false },
      { id: 'b', enabled: true },
      { id: 'c', enabled: false },
      { id: 'd', enabled: true }
    ]
    expect(orderProviders(list).map((p) => p.id)).toEqual(['b', 'd', 'a', 'c'])
  })

  it('moves a provider up when it is switched on and leaves the rest where they were', () => {
    const before = [{ id: 'a', enabled: true }, { id: 'b', enabled: false }, { id: 'c', enabled: false }]
    const after = before.map((p) => (p.id === 'c' ? { ...p, enabled: true } : p))
    expect(orderProviders(after).map((p) => p.id)).toEqual(['a', 'c', 'b'])
  })
})

describe('integrations gallery', () => {
  const github = INTEGRATIONS[0]!

  it('derives a card state from the switch and the token', () => {
    expect(cardState(github, undefined)).toBe('off')
    expect(cardState(github, status('github', { configured: false }))).toBe('needs-token')
    expect(cardState(github, status('github'))).toBe('connected')
    expect(cardState(INTEGRATIONS.find((e) => !e.kind)!, undefined)).toBe('planned')
  })

  it('filters by connection and by search text', () => {
    const statuses = [status('github'), status('notion', { enabled: false })]
    expect(filterIntegrations(INTEGRATIONS, statuses, 'connected', '').map((e) => e.id)).toEqual(['github'])
    expect(filterIntegrations(INTEGRATIONS, statuses, 'not-connected', '').map((e) => e.id)).not.toContain('github')
    expect(filterIntegrations(INTEGRATIONS, statuses, 'all', '  NOTION ').map((e) => e.id)).toEqual(['notion'])
  })

  it('asks for the checks permissions only when following checks', () => {
    expect(githubPermissions(false).map((p) => p.name)).toEqual(['Issues', 'Pull requests'])
    expect(githubPermissions(true).map((p) => p.name)).toEqual(['Issues', 'Pull requests', 'Checks', 'Actions'])
    expect(githubTokenUrl(false)).not.toContain('checks=')
    expect(githubTokenUrl(true)).toContain('checks=read')
  })
})

describe('integrations gallery: Linear, Slack and sections', () => {
  it('lists Linear and Slack as working integrations, and GitLab and Jira as planned', () => {
    expect(INTEGRATIONS.find((e) => e.id === 'linear')).toMatchObject({ kind: 'linear', group: 'sources', credential: 'API key' })
    expect(INTEGRATIONS.find((e) => e.id === 'slack')).toMatchObject({ kind: 'slack', group: 'publish', credential: 'webhook URL' })
    expect(INTEGRATIONS.filter((e) => !e.kind).map((e) => e.id)).toEqual(['gitlab', 'jira'])
  })

  it('groups the cards in page order and leaves out empty sections', () => {
    expect(groupIntegrations(INTEGRATIONS).map((g) => [g.id, g.entries.map((e) => e.id)])).toEqual([
      ['sources', ['github', 'notion', 'linear', 'obsidian']],
      ['publish', ['slack']],
      ['judgments', ['typesafe']],
      ['planned', ['gitlab', 'jira']]
    ])
    expect(groupIntegrations(INTEGRATIONS.filter((e) => e.id === 'slack')).map((g) => g.id)).toEqual(['publish'])
  })
})
