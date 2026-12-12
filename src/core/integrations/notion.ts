import type { NotionBoardInfo, NotionUser } from '@shared/autopilot'
import { NOTION_ID_PATTERN, normalizeNotionId, notionFilterProblem, type NotionIntakeFilter } from '@shared/autopilot-helpers'
import type { NotionSettings, WorkItem, WorkItemDetail, WorkItemRef } from '@shared/domain'
import { dashedPageId, normalizePageId } from '@shared/work'
import { z } from 'zod'
import { AppError } from '../errors'
import { renderWorkText } from './describe'
import { ApiHttp, validateApiUrl } from './net'
import { blocksToMarkdown, markdownToNotionBlocks, richText } from './notion-blocks'

/**
 * Notion over its REST API (internal-integration token). Like GitHub, every payload is untrusted:
 * parsed defensively, never executed or templated.
 */

/** Pinned: the shapes below are the ones this version returns. */
const NOTION_VERSION = '2022-06-28'
const BLOCKS_PER_REQUEST = 100
const MAX_BLOCK_PAGES = 5
const MAX_BLOCK_REQUESTS = 25
const MAX_DEPTH = 2
const MAX_USER_PAGES = 5
const LAST_EDITED_FIRST = [{ timestamp: 'last_edited_time', direction: 'descending' }]

type NotionRef = Extract<WorkItemRef, { source: 'notion' }>

export interface NotionDeps {
  settings(): Promise<NotionSettings>
  token(): Promise<string | undefined>
  fetch?: typeof fetch
}

const PlainTitle = z.array(z.object({ plain_text: z.string().optional() })).default([])
const Page = z.object({
  id: z.string(),
  url: z.string(),
  archived: z.boolean().optional(),
  last_edited_time: z.string(),
  properties: z.record(z.string(), z.unknown()).default({})
})
const Results = z.object({ results: z.array(z.unknown()).default([]), has_more: z.boolean().optional(), next_cursor: z.string().nullish() })

const UserRow = z.object({
  id: z.string(),
  type: z.string().optional(),
  name: z.string().nullish(),
  person: z.object({ email: z.string().optional() }).nullish()
})

const joinTitle = (parts: z.infer<typeof PlainTitle>): string => parts.map((p) => p.plain_text ?? '').join('').trim()

function safeUrl(text: string): string | null {
  try {
    const url = new URL(text)
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.toString() : null
  } catch {
    return null
  }
}

function containerTitleOf(database: unknown): string {
  return joinTitle(PlainTitle.catch([]).parse((database as { title?: unknown }).title)) || 'Notion board'
}

/** Title, state and labels out of a page's property bag. */
function readProperties(properties: Record<string, unknown>): { title: string; state: string; labels: string[] } {
  let title = ''
  let state = ''
  let labels: string[] = []
  for (const [name, value] of Object.entries(properties)) {
    const prop = value as { type?: string; title?: unknown; status?: { name?: string } | null; select?: { name?: string } | null; multi_select?: { name?: string }[] }
    if (prop.type === 'title') title = joinTitle(PlainTitle.catch([]).parse(prop.title))
    else if (prop.type === 'status' && prop.status?.name && !state) state = prop.status.name
    else if (prop.type === 'select' && /status|state/i.test(name) && prop.select?.name && !state) state = prop.select.name
    else if (prop.type === 'multi_select' && labels.length === 0 && Array.isArray(prop.multi_select))
      labels = prop.multi_select.map((o) => o?.name).filter((n): n is string => typeof n === 'string')
  }
  return { title: title || 'Untitled', state, labels }
}

export class NotionClient {
  constructor(private readonly deps: NotionDeps) {}

  protected async http(): Promise<{ http: ApiHttp; settings: NotionSettings }> {
    const settings = await this.deps.settings()
    const base = validateApiUrl(settings.apiUrl, 'The Notion API URL')
    const tokenRef = { value: '' }
    const http = new ApiHttp({
      base,
      service: 'Notion',
      fetch: this.deps.fetch,
      secrets: () => [tokenRef.value],
      headers: async () => {
        const token = await this.deps.token()
        if (!token) throw new AppError('No Notion token is saved. Add one in Settings → Integrations.', 'config')
        tokenRef.value = token
        return { Authorization: `Bearer ${token}`, 'Notion-Version': NOTION_VERSION }
      }
    })
    return { http, settings }
  }

  async whoami(): Promise<{ account: string; warnings: string[] }> {
    const { http, settings } = await this.http()
    const me = (await http.json({ path: '/users/me' })) as { name?: unknown; bot?: { workspace_name?: unknown } }
    const name = typeof me.name === 'string' && me.name ? me.name : 'Notion integration'
    const workspace = typeof me.bot?.workspace_name === 'string' ? ` · ${me.bot.workspace_name}` : ''
    const warnings: string[] = []
    if (settings.databaseId) {
      // A database that was not shared with the integration is the most common first-run mistake.
      await http.ok({ path: `/databases/${dashedPageId(settings.databaseId)}` }).catch((error) => {
        warnings.push(`The board database is not reachable: ${error instanceof Error ? error.message : 'unknown error'}`)
      })
    }
    return { account: `${name}${workspace}`, warnings }
  }

  /** The pages of the configured database, newest first. No database configured = nothing to list (not an error). */
  async listBoard(): Promise<WorkItem[]> {
    const { http, settings } = await this.http()
    if (!settings.databaseId) return []
    const id = dashedPageId(settings.databaseId)
    const [query, database] = await Promise.all([
      http.json({ method: 'POST', path: `/databases/${id}/query`, json: { page_size: 50, sorts: LAST_EDITED_FIRST } }),
      http.json({ path: `/databases/${id}` }).catch(() => ({}))
    ])
    return this.toItems(Results.parse(query).results, containerTitleOf(database))
  }

  /**
   * The people who can be chosen as "me" for autopilot (ADR-0085). A token is a bot, so the person picks their own user once.
   * Bots and guests are left out; the answer is paged and capped.
   */
  async listUsers(): Promise<NotionUser[]> {
    const { http } = await this.http()
    const users: NotionUser[] = []
    let cursor: string | undefined
    for (let page = 0; page < MAX_USER_PAGES; page++) {
      const query = cursor ? `&start_cursor=${encodeURIComponent(cursor)}` : ''
      const body = Results.parse(await http.json({ path: `/users?page_size=100${query}` }))
      for (const raw of body.results) {
        const user = UserRow.safeParse(raw)
        if (!user.success || user.data.type !== 'person' || !NOTION_ID_PATTERN.test(user.data.id)) continue
        const email = user.data.person?.email
        users.push({ id: normalizeNotionId(user.data.id), name: (user.data.name ?? '').trim().slice(0, 120) || 'Unnamed user', ...(email ? { email: email.slice(0, 200) } : {}) })
      }
      if (!body.has_more || !body.next_cursor) break
      cursor = body.next_cursor
    }
    return users.sort((a, b) => a.name.localeCompare(b.name))
  }

  /** The properties of the board database a filter can use: the people properties and the status or select ones, with their values. */
  async describeBoard(): Promise<NotionBoardInfo> {
    const { http, settings } = await this.http()
    if (!settings.databaseId) throw new AppError('Choose the board database in Settings → Integrations first.', 'config')
    const database = (await http.json({ path: `/databases/${dashedPageId(settings.databaseId)}` })) as {
      title?: unknown
      properties?: Record<string, { type?: unknown; status?: { options?: { name?: unknown }[] }; select?: { options?: { name?: unknown }[] } } | undefined>
    }
    const people: string[] = []
    const statuses: NotionBoardInfo['statuses'] = []
    for (const [name, prop] of Object.entries(database.properties ?? {})) {
      if (prop?.type === 'people') people.push(name)
      if (prop?.type === 'status' || prop?.type === 'select') {
        const raw = (prop.type === 'status' ? prop.status?.options : prop.select?.options) ?? []
        statuses.push({ name, type: prop.type, options: raw.map((o) => o?.name).filter((n): n is string => typeof n === 'string').slice(0, 100) })
      }
    }
    return { title: containerTitleOf(database), people: people.sort((a, b) => a.localeCompare(b)), statuses: statuses.sort((a, b) => a.name.localeCompare(b.name)) }
  }

  /**
   * The pages assigned to one person with one of the ready statuses (ADR-0085): what autopilot may start. The filter is sent
   * to Notion in the request body, and every row that comes back is checked again here, because the answer is hostile text
   * about to steer an unattended run. It throws on an incomplete filter or a database whose properties are not what the
   * filter names; it never falls back to "everything recently edited".
   */
  async listAssigned(filter: NotionIntakeFilter): Promise<WorkItem[]> {
    const problem = notionFilterProblem(filter)
    if (problem) throw new AppError(problem, 'config')
    const { http, settings } = await this.http()
    if (!settings.databaseId) throw new AppError('Choose the board database in Settings → Integrations first.', 'config')
    const id = dashedPageId(settings.databaseId)

    const database = (await http.json({ path: `/databases/${id}` })) as { title?: unknown; properties?: Record<string, { type?: unknown } | undefined> }
    const properties = database.properties ?? {}
    if (properties[filter.assigneeProperty]?.type !== 'people')
      throw new AppError(`"${filter.assigneeProperty}" is not a people property of the board database.`, 'config')
    const statusType = properties[filter.statusProperty]?.type
    if (statusType !== 'status' && statusType !== 'select')
      throw new AppError(`"${filter.statusProperty}" is not a status or select property of the board database.`, 'config')

    const ready = [...new Set(filter.readyValues.map((v) => v.trim()).filter(Boolean))]
    const query = await http.json({
      method: 'POST',
      path: `/databases/${id}/query`,
      json: {
        page_size: 50,
        filter: {
          and: [
            { property: filter.assigneeProperty, people: { contains: dashedPageId(filter.assigneeUserId) } },
            { or: ready.map((value) => ({ property: filter.statusProperty, [statusType]: { equals: value } })) }
          ]
        },
        sorts: LAST_EDITED_FIRST
      }
    })

    const wanted = normalizeNotionId(filter.assigneeUserId)
    const rows = Results.parse(query).results.filter((raw) => {
      const props = (Page.safeParse(raw).data?.properties ?? {}) as Record<string, { type?: string; people?: { id?: unknown }[]; status?: { name?: string } | null; select?: { name?: string } | null } | undefined>
      const assignees = props[filter.assigneeProperty]?.people ?? []
      if (!assignees.some((p) => typeof p?.id === 'string' && normalizeNotionId(p.id) === wanted)) return false
      const prop = props[filter.statusProperty]
      const status = (statusType === 'status' ? prop?.status?.name : prop?.select?.name) ?? ''
      return ready.includes(status)
    })
    return this.toItems(rows, containerTitleOf(database))
  }

  private toItems(rows: unknown[], containerTitle: string): WorkItem[] {
    const items: WorkItem[] = []
    for (const raw of rows) {
      const page = Page.safeParse(raw)
      if (!page.success || !/^[0-9a-fA-F-]{32,36}$/.test(page.data.id) || page.data.archived) continue
      const url = safeUrl(page.data.url)
      if (!url) continue
      const props = readProperties(page.data.properties)
      items.push({
        ref: { source: 'notion', pageId: normalizePageId(page.data.id) },
        title: props.title,
        url,
        state: props.state || 'open',
        reasons: ['board'],
        labels: props.labels,
        container: containerTitle,
        updatedAt: Date.parse(page.data.last_edited_time) || 0
      })
    }
    return items
  }

  async getItem(ref: NotionRef): Promise<WorkItemDetail> {
    const { http } = await this.http()
    const id = dashedPageId(ref.pageId)
    const page = Page.safeParse(await http.json({ path: `/pages/${id}` }))
    if (!page.success) throw new AppError('Notion returned a page in a shape Forgeloop does not understand.', 'bad-request')
    const url = safeUrl(page.data.url)
    if (!url) throw new AppError('Notion returned an invalid link for this page.', 'bad-request')
    const props = readProperties(page.data.properties)
    const budget = { requests: MAX_BLOCK_REQUESTS }
    const blocks = await this.blocks(http, id, 0, budget)
    const detail = {
      item: {
        ref: { source: 'notion' as const, pageId: normalizePageId(page.data.id) },
        title: props.title,
        url,
        state: page.data.archived ? 'archived' : props.state || 'open',
        reasons: [],
        labels: props.labels,
        updatedAt: Date.parse(page.data.last_edited_time) || 0
      },
      body: blocksToMarkdown(blocks),
      comments: []
    }
    return { ...detail, ...renderWorkText(detail) }
  }

  /** Child blocks, paged, with one more level of children for toggles and nested lists. The request budget bounds the total work. */
  private async blocks(http: ApiHttp, blockId: string, depth: number, budget: { requests: number }): Promise<unknown[]> {
    const all: unknown[] = []
    let cursor: string | undefined
    for (let page = 0; page < MAX_BLOCK_PAGES && budget.requests > 0; page++) {
      budget.requests--
      const json = Results.parse(
        await http.json({ path: `/blocks/${blockId}/children?page_size=${BLOCKS_PER_REQUEST}${cursor ? `&start_cursor=${encodeURIComponent(cursor)}` : ''}` })
      )
      all.push(...json.results)
      if (!json.has_more || !json.next_cursor) break
      cursor = json.next_cursor
    }
    if (depth < MAX_DEPTH) {
      for (const raw of all) {
        const b = raw as { id?: unknown; has_children?: unknown; type?: unknown }
        if (b.has_children === true && typeof b.id === 'string' && /^[0-9a-fA-F-]{32,36}$/.test(b.id) && b.type !== 'child_page' && budget.requests > 0)
          (raw as { children?: unknown[] }).children = await this.blocks(http, b.id, depth + 1, budget)
      }
    }
    return all
  }

  /** Creates a page under `parentPageId` and returns its link. Long text goes in follow-up requests (100 blocks each). */
  async createPage(parentPageId: string, title: string, markdown: string): Promise<string | undefined> {
    const { http } = await this.http()
    const { blocks } = markdownToNotionBlocks(markdown)
    const first = blocks.slice(0, BLOCKS_PER_REQUEST)
    const created = (await http.json({
      method: 'POST',
      path: '/pages',
      json: {
        parent: { page_id: dashedPageId(parentPageId) },
        properties: { title: { title: richText(title.slice(0, 200) || 'Untitled') } },
        children: first
      }
    })) as { id?: unknown; url?: unknown }
    if (typeof created.id === 'string') await this.appendChunks(http, created.id, blocks.slice(BLOCKS_PER_REQUEST))
    return typeof created.url === 'string' ? (safeUrl(created.url) ?? undefined) : undefined
  }

  async appendToPage(pageId: string, markdown: string): Promise<string | undefined> {
    const { http } = await this.http()
    await this.appendChunks(http, dashedPageId(pageId), markdownToNotionBlocks(markdown).blocks)
    return undefined
  }

  private async appendChunks(http: ApiHttp, blockId: string, blocks: unknown[]): Promise<void> {
    for (let i = 0; i < blocks.length; i += BLOCKS_PER_REQUEST)
      await http.json({ method: 'PATCH', path: `/blocks/${blockId}/children`, json: { children: blocks.slice(i, i + BLOCKS_PER_REQUEST) } })
  }
}
