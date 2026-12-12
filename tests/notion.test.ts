import { describe, expect, it } from 'vitest'
import { NotionClient } from '../src/core/integrations/notion'
import { DB_ID, NOTION_ME, NOTION_OTHER, NOTION_TOKEN, PAGE_ID, PARENT_ID, fakeNotion } from './service-harness'

function client(url: string, extra: { databaseId?: string | undefined; token?: string | undefined } = {}) {
  return new NotionClient({
    settings: async () => ({ enabled: true, apiUrl: url, databaseId: 'databaseId' in extra ? extra.databaseId : DB_ID, parentPageId: PARENT_ID }),
    token: async () => ('token' in extra ? extra.token : NOTION_TOKEN)
  })
}

describe('Notion: board and pages', () => {
  it('lists the database as work items, dropping archived rows and rows with unsafe links', async () => {
    const notion = await fakeNotion()
    const items = await client(notion.url).listBoard()
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({
      ref: { source: 'notion', pageId: PAGE_ID },
      title: 'Fix login',
      state: 'In progress',
      labels: ['auth'],
      reasons: ['board'],
      container: 'Sprint board',
      url: 'https://www.notion.so/Fix-login-1111'
    })
    expect(items[0]?.updatedAt).toBe(Date.parse('2026-03-02T10:00:00Z'))
  })

  it('lists nothing (not an error) when no board database is configured', async () => {
    const notion = await fakeNotion()
    expect(await client(notion.url, { databaseId: undefined }).listBoard()).toEqual([])
    expect(notion.requests).toHaveLength(0)
  })

  it('reads a page as text, following pagination and one level of nested blocks', async () => {
    const notion = await fakeNotion()
    const detail = await client(notion.url).getItem({ source: 'notion', pageId: PAGE_ID })
    expect(detail.item).toMatchObject({ title: 'Fix login', state: 'In progress' })
    expect(detail.body).toBe('## Problem\n- Users are logged out\n  - after 30 minutes\nSee the incident notes.')
    expect(detail.text).toContain('written by other people')
    expect(detail.text).toContain('Notion page · In progress')
    expect(notion.requests.every((r) => r.headers.authorization === `Bearer ${NOTION_TOKEN}`)).toBe(true)
  })

  it('tells the user to share the page when Notion cannot see it', async () => {
    const notion = await fakeNotion()
    await expect(client(notion.url).getItem({ source: 'notion', pageId: '77777777888899990000aaaaaaaaaaaa' })).rejects.toThrow(/Share the page/)
  })
})

describe('Notion: connection', () => {
  it('names the bot and workspace, and warns when the board database was not shared', async () => {
    const shared = await fakeNotion()
    expect(await client(shared.url).whoami()).toEqual({ account: 'Factory · Acme HQ', warnings: [] })

    const unshared = await fakeNotion({ databaseShared: false })
    const who = await client(unshared.url).whoami()
    expect(who.warnings[0]).toMatch(/board database is not reachable/)
  })

  it('rejects a wrong or missing token', async () => {
    const notion = await fakeNotion()
    await expect(client(notion.url, { token: 'ntn_wrong' }).whoami()).rejects.toThrow(/rejected the token/)
    await expect(client(notion.url, { token: undefined }).whoami()).rejects.toThrow(/No Notion token/)
  })
})

describe('Notion: writing', () => {
  it('creates a page under the parent, sending the first 100 blocks with it and the rest in follow-ups', async () => {
    const notion = await fakeNotion()
    const md = Array.from({ length: 230 }, (_, i) => `- item ${i}`).join('\n')
    const url = await client(notion.url).createPage(PARENT_ID, 'Release notes', md)

    expect(url).toBe('https://www.notion.so/New-page-cccc')
    expect(notion.created).toHaveLength(1)
    const page = notion.created[0] as { parent: { page_id: string }; properties: { title: { title: { text: { content: string } }[] } }; children: unknown[] }
    expect(page.parent.page_id).toBe('99999999-8888-7777-6666-555555555555')
    expect(page.properties.title.title[0]?.text.content).toBe('Release notes')
    expect(page.children).toHaveLength(100)
    expect(notion.appended.map((a) => a.children.length)).toEqual([100, 30])
    expect(notion.appended.every((a) => a.id === 'cccccccc-1111-2222-3333-444444444444')).toBe(true)
  })

  it('appends to an existing page', async () => {
    const notion = await fakeNotion()
    await client(notion.url).appendToPage(PAGE_ID, '## Update\n\nDone.')
    expect(notion.appended).toHaveLength(1)
    expect(notion.appended[0]?.id).toBe('11111111-2222-3333-4444-555555555555')
    expect(notion.appended[0]?.children.map((c) => (c as { type: string }).type)).toEqual(['heading_2', 'paragraph'])
  })
})

describe('Notion: task intake (ADR-0085, used by the edition)', () => {
  const rich = (text: string) => [{ type: 'text', plain_text: text, text: { content: text } }]
  const dashed = (id: string) => `${id.slice(0, 8)}-${id.slice(8, 12)}-${id.slice(12, 16)}-${id.slice(16, 20)}-${id.slice(20)}`
  const filter = { assigneeProperty: 'Owner', assigneeUserId: NOTION_ME, statusProperty: 'Status', readyValues: ['Ready'] }
  const row = (id: string, owners: string[], status: string, extra: Record<string, unknown> = {}) => ({
    object: 'page', id: dashed(id), url: `https://www.notion.so/${id.slice(0, 4)}`, last_edited_time: '2026-03-02T10:00:00Z',
    properties: {
      Name: { type: 'title', title: rich(`Task ${id.slice(0, 2)}`) },
      Status: { type: 'status', status: { name: status } },
      Owner: { type: 'people', people: owners.map((o) => ({ id: dashed(o) })) }
    },
    ...extra
  })

  it('lists people only: no bots, no broken ids, every page of the answer, sorted by name', async () => {
    const notion = await fakeNotion()
    expect(await client(notion.url).listUsers()).toEqual([
      { id: NOTION_ME, name: 'Ana', email: 'ana@example.com' },
      { id: NOTION_OTHER, name: 'Zed', email: 'zed@example.com' }
    ])
  })

  it('asks Notion for this person and these statuses, in the request body', async () => {
    const notion = await fakeNotion({ queryResults: [row('aa000000111122223333444444444444', [NOTION_ME], 'Ready')] })
    const items = await client(notion.url).listAssigned({ ...filter, readyValues: ['Ready', 'To do'] })
    expect(items.map((i) => i.title)).toEqual(['Task aa'])
    expect(notion.queries.at(-1)?.filter).toEqual({
      and: [
        { property: 'Owner', people: { contains: dashed(NOTION_ME) } },
        { or: [{ property: 'Status', status: { equals: 'Ready' } }, { property: 'Status', status: { equals: 'To do' } }] }
      ]
    })
  })

  it('uses select equality when the status property is a select', async () => {
    const notion = await fakeNotion({ queryResults: [] })
    await client(notion.url).listAssigned({ ...filter, statusProperty: 'Phase' })
    expect(JSON.stringify(notion.queries.at(-1)?.filter)).toContain('"select":{"equals":"Ready"}')
  })

  it('checks every row again: another assignee, another status or an archived page never gets through', async () => {
    const notion = await fakeNotion({
      queryResults: [
        row('aa000000111122223333444444444444', [NOTION_ME, NOTION_OTHER], 'Ready'),
        row('bb000000111122223333444444444444', [NOTION_OTHER], 'Ready'),
        row('cc000000111122223333444444444444', [NOTION_ME], 'Backlog'),
        row('dd000000111122223333444444444444', [NOTION_ME], 'Ready', { archived: true }),
        row('ee000000111122223333444444444444', [NOTION_ME], 'Ready', { url: 'javascript:alert(1)' })
      ]
    })
    const items = await client(notion.url).listAssigned(filter)
    expect(items.map((i) => i.title)).toEqual(['Task aa'])
    expect(items[0]?.ref).toEqual({ source: 'notion', pageId: 'aa000000111122223333444444444444' })
  })

  it('refuses an incomplete filter before any request, never listing "everything recent"', async () => {
    const notion = await fakeNotion()
    await expect(client(notion.url).listAssigned({ ...filter, assigneeUserId: '' })).rejects.toThrow(/Choose your Notion user/)
    await expect(client(notion.url).listAssigned({ ...filter, readyValues: [] })).rejects.toThrow(/at least one status/)
    expect(notion.requests).toHaveLength(0)
  })

  it('refuses properties that are not what the filter names, and a missing board', async () => {
    const notion = await fakeNotion()
    await expect(client(notion.url).listAssigned({ ...filter, assigneeProperty: 'Tags' })).rejects.toThrow(/not a people property/)
    await expect(client(notion.url).listAssigned({ ...filter, statusProperty: 'Notes' })).rejects.toThrow(/not a status or select property/)
    await expect(client(notion.url, { databaseId: undefined }).listAssigned(filter)).rejects.toThrow(/Choose the board database/)
    expect(notion.queries).toHaveLength(0)
  })
})
