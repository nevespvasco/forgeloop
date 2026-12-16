import { dashedPageId, normalizePageId } from '@shared/work'
import { z } from 'zod'
import { AppError } from '../errors'
import { NotionClient } from './notion'
import { markdownToNotionBlocks, richText } from './notion-blocks'

/**
 * What the Autopilot edition adds on top of the Notion client (ADR-0096): read and set a task's status, and create a follow-up task
 * in the same board. The status property is the one the person chose in the project's setup; its name travels in the body.
 */

const PAGE_ID = /^[0-9a-fA-F]{32}$|^[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$/
/** A relation property that names what a page needs first (English and Portuguese). */
const DEPENDS_PROPERTY = /depend|block|requir|requer|bloque|pr[eé]-?requisit/i

const PageProps = z.object({ properties: z.record(z.string(), z.unknown()).default({}) })

export class NotionEditionClient extends NotionClient {
  /** The status (or select) value of a page, or an empty string when the property is empty. */
  async currentStatus(pageId: string, property: string): Promise<string> {
    const { http } = await this.http()
    const page = PageProps.safeParse(await http.json({ path: `/pages/${dashedPageId(pageId)}` }))
    if (!page.success) throw new AppError('Notion returned a page in a shape Forgeloop does not understand.', 'bad-request')
    const prop = page.data.properties[property] as { type?: string; status?: { name?: string } | null; select?: { name?: string } | null } | undefined
    if (!prop || (prop.type !== 'status' && prop.type !== 'select')) throw new AppError(`"${property}" is not a status or select property.`, 'config')
    return (prop.type === 'status' ? prop.status?.name : prop.select?.name) ?? ''
  }

  /**
   * The pages a page says it needs first: the pages in its relation properties whose name says "depends on / blocked by / requires"
   * (English or Portuguese). Reads only. Ids are returned dashless and lower-case, at most five.
   */
  async dependencyPages(pageId: string): Promise<string[]> {
    const { http } = await this.http()
    const page = PageProps.safeParse(await http.json({ path: `/pages/${dashedPageId(pageId)}` }))
    if (!page.success) throw new AppError('Notion returned a page in a shape Forgeloop does not understand.', 'bad-request')
    const ids: string[] = []
    for (const [name, raw] of Object.entries(page.data.properties)) {
      const prop = raw as { type?: string; relation?: { id?: unknown }[] } | undefined
      if (prop?.type !== 'relation' || !DEPENDS_PROPERTY.test(name)) continue
      for (const rel of prop.relation ?? []) if (typeof rel.id === 'string' && PAGE_ID.test(rel.id)) ids.push(normalizePageId(rel.id))
    }
    return [...new Set(ids)].slice(0, 5)
  }

  /** A page named by a relation: its title and status, or `found: false` when it is gone or not shared with the integration. */
  async lookupPage(pageId: string, property: string): Promise<{ found: false } | { found: true; title: string; state: string }> {
    if (!PAGE_ID.test(pageId)) return { found: false }
    const { http } = await this.http()
    let page: unknown
    try {
      page = await http.json({ path: `/pages/${dashedPageId(pageId)}` })
    } catch (error) {
      if (error instanceof AppError && error.code === 'not-found') return { found: false }
      throw error
    }
    const parsed = PageProps.safeParse(page)
    if (!parsed.success) throw new AppError('Notion returned a page in a shape Forgeloop does not understand.', 'bad-request')
    const props = parsed.data.properties as Record<string, { type?: string; title?: { plain_text?: string }[]; status?: { name?: string } | null; select?: { name?: string } | null } | undefined>
    const title = Object.values(props).find((p) => p?.type === 'title')?.title?.map((t) => t.plain_text ?? '').join('').trim() ?? ''
    const prop = props[property]
    const state = (prop?.type === 'status' ? prop.status?.name : prop?.type === 'select' ? prop.select?.name : '') ?? ''
    return { found: true, title: title.slice(0, 120), state }
  }

  async setStatus(pageId: string, property: string, value: string): Promise<void> {
    const { http } = await this.http()
    const page = PageProps.safeParse(await http.json({ path: `/pages/${dashedPageId(pageId)}` }))
    const type = (page.success ? (page.data.properties[property] as { type?: string } | undefined)?.type : undefined) ?? ''
    if (type !== 'status' && type !== 'select') throw new AppError(`"${property}" is not a status or select property.`, 'config')
    await http.json({ method: 'PATCH', path: `/pages/${dashedPageId(pageId)}`, json: { properties: { [property]: { [type]: { name: value } } } } })
  }

  /** A new page in the board database, with the title and a body, and a footer saying it was made by the agent. Returns its link. */
  async createFollowUp(title: string, markdown: string): Promise<string | undefined> {
    const { http, settings } = await this.http()
    if (!settings.databaseId) throw new AppError('Choose the board database in Settings → Integrations first.', 'config')
    const database = (await http.json({ path: `/databases/${dashedPageId(settings.databaseId)}` })) as { properties?: Record<string, { type?: unknown } | undefined> }
    const titleProperty = Object.entries(database.properties ?? {}).find(([, p]) => p?.type === 'title')?.[0]
    if (!titleProperty) throw new AppError('The board database has no title property.', 'config')
    const { blocks } = markdownToNotionBlocks(markdown)
    const created = (await http.json({
      method: 'POST',
      path: '/pages',
      json: { parent: { database_id: dashedPageId(settings.databaseId) }, properties: { [titleProperty]: { title: richText(title.slice(0, 200) || 'Follow-up') } }, children: blocks.slice(0, 100) }
    })) as { url?: unknown }
    return typeof created.url === 'string' && created.url.startsWith('https://') ? created.url : undefined
  }
}
