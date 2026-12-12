import { describe, expect, it } from 'vitest'
import { WorkItemRefSchema } from '../src/shared/domain'
import { dashedPageId, extractNotionId, normalizePageId, parseWorkItemUrl, workItemKey, workItemLabel } from '../src/shared/work'

describe('parseWorkItemUrl', () => {
  it('reads GitHub issue and pull request links, on github.com and on an enterprise host', () => {
    expect(parseWorkItemUrl('https://github.com/acme/api/pull/42')).toEqual({ source: 'github', repo: 'acme/api', number: 42, kind: 'pr' })
    expect(parseWorkItemUrl('https://github.com/acme/api/issues/7#issuecomment-1')).toEqual({ source: 'github', repo: 'acme/api', number: 7, kind: 'issue' })
    expect(parseWorkItemUrl('  https://ghe.corp.example/team/svc.go/pull/3/files  ')).toEqual({ source: 'github', repo: 'team/svc.go', number: 3, kind: 'pr' })
  })

  it('reads Notion links by the last 32 hex digits of the path', () => {
    expect(parseWorkItemUrl('https://www.notion.so/acme/Fix-login-1111111122223333444455555555555a?pvs=4')).toEqual({
      source: 'notion',
      pageId: '1111111122223333444455555555555a'
    })
    expect(parseWorkItemUrl('https://acme.notion.site/Roadmap-aaaaaaaabbbbccccddddeeeeeeeeeeee')).toMatchObject({ source: 'notion' })
  })

  it('rejects everything else', () => {
    for (const text of ['', 'https://github.com/../x/pull/1', 'https://github.com/a/../pull/1', 'not a url', 'ftp://github.com/a/b/pull/1', 'https://github.com/acme/api', 'https://github.com/acme/api/pull/0', 'https://github.com/acme/api/pull/x', 'https://example.com/page', 'javascript:alert(1)'])
      expect(parseWorkItemUrl(text), text).toBeNull()
  })
})

describe('Notion ids', () => {
  it('normalises, dashes and extracts', () => {
    const id = 'AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE'
    expect(normalizePageId(id)).toBe('aaaaaaaabbbbccccddddeeeeeeeeeeee')
    expect(dashedPageId('aaaaaaaabbbbccccddddeeeeeeeeeeee')).toBe('aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee')
    expect(extractNotionId(id)).toBe('aaaaaaaabbbbccccddddeeeeeeeeeeee')
    expect(extractNotionId('https://www.notion.so/Board-aaaaaaaabbbbccccddddeeeeeeeeeeee?v=1')).toBe('aaaaaaaabbbbccccddddeeeeeeeeeeee')
    expect(extractNotionId('hello')).toBeNull()
    expect(extractNotionId('https://github.com/a/b/pull/1')).toBeNull()
  })
})

describe('refs', () => {
  it('has stable keys and labels', () => {
    expect(workItemKey({ source: 'github', repo: 'a/b', number: 3, kind: 'pr' })).toBe('github:a/b#3')
    expect(workItemLabel({ source: 'github', repo: 'a/b', number: 3, kind: 'pr' })).toBe('a/b#3')
    expect(workItemKey({ source: 'notion', pageId: 'AAAAAAAABBBBCCCCDDDDEEEEEEEEEEEE' })).toBe('notion:aaaaaaaabbbbccccddddeeeeeeeeeeee')
  })

  it('rejects refs that could escape an API path', () => {
    for (const repo of ['../../etc/passwd', '../x', './x', 'a/..', 'a/.', 'a.b/c', 'a/b/c', 'a b/c', 'a/b?x=1', '/a/b', 'a/'])
      expect(WorkItemRefSchema.safeParse({ source: 'github', repo, number: 1, kind: 'pr' }).success, repo).toBe(false)
    expect(WorkItemRefSchema.safeParse({ source: 'github', repo: 'a/b', number: -1, kind: 'pr' }).success).toBe(false)
    expect(WorkItemRefSchema.safeParse({ source: 'github', repo: 'a/b', number: 1.5, kind: 'pr' }).success).toBe(false)
    expect(WorkItemRefSchema.safeParse({ source: 'notion', pageId: '../../x' }).success).toBe(false)
    expect(WorkItemRefSchema.safeParse({ source: 'gitlab', repo: 'a/b', number: 1 }).success).toBe(false)
  })
})

describe('Obsidian note refs', () => {
  const note = (path: string, vaultId = 'notes') => ({ source: 'obsidian' as const, vaultId, path })

  it('have a stable key and a short label', () => {
    expect(workItemKey(note('Tasks/Fix it.md'))).toBe('obsidian:notes:Tasks/Fix it.md')
    expect(workItemLabel(note('Tasks/Fix it.md'))).toBe('Fix it')
    // the same name typed two ways is one note
    expect(workItemKey(note('Tasks/Café.md'))).toBe(workItemKey(note('Tasks/Café.md')))
  })

  it('accept only a Markdown file inside the vault', () => {
    for (const path of ['Tasks/a.md', 'a b/c d.MD', 'Tasks/Café.md']) expect(WorkItemRefSchema.safeParse(note(path)).success, path).toBe(true)
    for (const path of ['../x.md', '/etc/x.md', 'a/../x.md', '.obsidian/app.md', 'Tasks/.hidden.md', 'x.txt', 'a\\b.md', 'a\nb.md', '', `${'x'.repeat(401)}.md`])
      expect(WorkItemRefSchema.safeParse(note(path)).success, JSON.stringify(path)).toBe(false)
    for (const vaultId of ['', '../x', 'a b', 'x'.repeat(61)]) expect(WorkItemRefSchema.safeParse(note('a.md', vaultId)).success, vaultId).toBe(false)
  })
})
