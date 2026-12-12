import { dashedPageId } from '@shared/work'
import { z } from 'zod'
import { AppError } from '../errors'
import { NotionClient } from './notion'
import { markdownToNotionBlocks, richText } from './notion-blocks'

/**
 * What the Autopilot edition adds on top of the Notion client (ADR-0096): read and set a task's status, and create a follow-up task
 * in the same board. The status property is the one the person chose in the project's setup; its name travels in the body.
 */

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
