/**
 * Pure helpers for work items (GitHub issues / pull requests, Notion pages). Browser-safe and shared
 * by core and the renderer, so what the UI shows and what core accepts cannot drift.
 */
import type { WorkItemRef } from './domain'

/** Stable identity of a ref, for React keys, de-duplication and idempotency keys. */
export function workItemKey(ref: WorkItemRef): string {
  if (ref.source === 'github') return `github:${ref.repo}#${ref.number}`
  if (ref.source === 'linear') return `linear:${ref.id}`
  if (ref.source === 'obsidian') return `obsidian:${ref.vaultId}:${ref.path.normalize('NFC')}`
  return `notion:${normalizePageId(ref.pageId)}`
}

/** Short human label: `acme/api#42` or `Notion page`. */
export function workItemLabel(ref: WorkItemRef): string {
  if (ref.source === 'github') return `${ref.repo}#${ref.number}`
  if (ref.source === 'obsidian') return ref.path.replace(/\.md$/i, '').split('/').pop() ?? 'Obsidian note'
  return ref.source === 'linear' ? ref.id : 'Notion page'
}

/** Notion ids are 32 hex digits; the dashed form is the same id. Returns the dashless, lower-case form. */
export function normalizePageId(id: string): string {
  return id.replace(/-/g, '').toLowerCase()
}

/** The dashed form the Notion API prefers. Input must be a valid page id. */
export function dashedPageId(id: string): string {
  const h = normalizePageId(id)
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`
}

const GITHUB_PATH = /^\/([A-Za-z0-9_-]{1,100})\/((?!\.{1,2}\/)[A-Za-z0-9_.-]{1,100})\/(issues|pull)\/(\d{1,10})(?:[/?#].*)?$/
const NOTION_HOST = /(^|\.)notion\.(so|site)$/i
const LINEAR_HOST = /^(www\.)?linear\.app$/i
const LINEAR_PATH = /^\/[A-Za-z0-9_-]{1,100}\/issue\/([A-Za-z][A-Za-z0-9]{0,9}-\d{1,7})(?:[/?#].*)?$/

/**
 * Turn a pasted link into a ref, or null. Accepts `https://<host>/owner/repo/issues/12`,
 * `.../pull/12`, a linear.app issue link, and any notion.so / notion.site page link (the page id is the last 32 hex digits
 * of the path). Whether the host is the one the user configured is checked where the request is made.
 */
export function parseWorkItemUrl(text: string): WorkItemRef | null {
  let url: URL
  try {
    url = new URL(text.trim())
  } catch {
    return null
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null

  if (NOTION_HOST.test(url.hostname)) {
    const match = /([0-9a-fA-F]{32})(?:[^0-9a-fA-F]|$)/.exec(url.pathname.replace(/-/g, ''))
    return match ? { source: 'notion', pageId: (match[1] as string).toLowerCase() } : null
  }

  if (LINEAR_HOST.test(url.hostname)) {
    const match = LINEAR_PATH.exec(url.pathname)
    return match ? { source: 'linear', id: (match[1] as string).toUpperCase() } : null
  }

  const gh = GITHUB_PATH.exec(url.pathname)
  if (!gh) return null
  const number = Number(gh[4])
  if (!Number.isSafeInteger(number) || number < 1) return null
  return { source: 'github', repo: `${gh[1]}/${gh[2]}`, number, kind: gh[3] === 'pull' ? 'pr' : 'issue' }
}

/**
 * Pull a Notion page / database id out of whatever the user pasted: a bare id (dashed or not) or a
 * notion.so / notion.site link. Returns the dashless lower-case id, or null.
 */
export function extractNotionId(text: string): string | null {
  const trimmed = text.trim()
  if (/^[0-9a-fA-F]{32}$|^[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$/.test(trimmed)) return normalizePageId(trimmed)
  const ref = parseWorkItemUrl(trimmed)
  return ref?.source === 'notion' ? normalizePageId(ref.pageId) : null
}
