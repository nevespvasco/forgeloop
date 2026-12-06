import { describe, expect, it } from 'vitest'
import type { Project } from '@shared/domain'
import { rankProjects } from '../src/renderer/src/lib/projectPicker'

const project = (id: string, name: string, path: string, updatedAt = 0, archivedAt?: number): Project => ({
  id,
  name,
  path,
  context: { include: [], exclude: [], maxBytes: 60_000, includeTree: true },
  templateIds: [],
  createdAt: 0,
  updatedAt,
  ...(archivedAt === undefined ? {} : { archivedAt })
})

const billing = project('billing', 'Billing API', '/work/billing-api', 10)
const docs = project('docs', 'Docs site', '/work/docs-site', 30)
const shop = project('shop', 'Shop frontend', '/work/shop-frontend', 20)
const old = project('old', 'Old billing', '/work/old', 99, 5)
const all = [billing, docs, shop, old]
const ids = (list: Project[]): string[] => list.map((p) => p.id)

describe('rankProjects', () => {
  it('hides archived projects and puts the most recently changed first', () => {
    expect(ids(rankProjects(all, undefined))).toEqual(['docs', 'shop', 'billing'])
  })

  it('lets a recently used folder outrank a later edit', () => {
    expect(ids(rankProjects(all, [{ path: '/work/billing-api', lastUsedAt: 100 }]))).toEqual(['billing', 'docs', 'shop'])
  })

  it('breaks ties by name', () => {
    const a = project('a', 'Alpha', '/a')
    const b = project('b', 'Beta', '/b')
    expect(ids(rankProjects([b, a], []))).toEqual(['a', 'b'])
  })

  it('filters on every word across name and path, case ignored', () => {
    expect(ids(rankProjects(all, [], 'SITE'))).toEqual(['docs'])
    expect(ids(rankProjects(all, [], 'work front'))).toEqual(['shop'])
    expect(ids(rankProjects(all, [], 'nothing'))).toEqual([])
  })

  it('ranks a name prefix above a name match above a path-only match', () => {
    const apiDocs = project('api-docs', 'API docs', '/work/api-docs', 1)
    const gateway = project('gateway', 'Gateway', '/work/api-gateway', 50)
    expect(ids(rankProjects([billing, apiDocs, gateway], [], 'api'))).toEqual(['api-docs', 'billing', 'gateway'])
  })
})
