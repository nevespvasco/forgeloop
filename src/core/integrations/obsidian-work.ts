import type { ObsidianSettings, ObsidianVault as VaultSetting, WorkItem, WorkItemDetail, WorkItemRef } from '@shared/domain'
import { compareCodeUnits } from '@shared/compare'
import { cleanFrontmatterValue, fieldText, noteBody, parseFrontmatter, type FrontmatterValue } from '@shared/frontmatter'
import { normalizeAssignee, obsidianFilterProblem, type ObsidianIntakeFilter } from '@shared/autopilot-helpers'
import type { ObsidianVaultInfo } from '@shared/autopilot'
import { AppError } from '../errors'
import { renderWorkText } from './describe'
import { ObsidianVault, type NoteSummary } from './obsidian'

type NoteRef = Extract<WorkItemRef, { source: 'obsidian' }>

/** The value of a note's `status` field that means "ready" when the vault lists none of its own. */
export const DEFAULT_READY = ['ready']

const lower = (text: string): string => text.normalize('NFC').trim().toLowerCase()

/** The `status` field of a note, as the text it is compared on. Lists count as their joined items. */
export const statusOf = (fields: Map<string, FrontmatterValue> | undefined, field = 'status'): string => lower(fieldText(fields?.get(field)))

export function isReady(fields: Map<string, FrontmatterValue> | undefined, vault: Pick<VaultSetting, 'readyValues'>, field = 'status'): boolean {
  const ready = (vault.readyValues && vault.readyValues.length > 0 ? vault.readyValues : DEFAULT_READY).map(lower)
  return ready.includes(statusOf(fields, field))
}

const tagsOf = (fields: Map<string, FrontmatterValue> | undefined): string[] => {
  const raw = fields?.get('tags')
  const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(',') : []
  return list.map((tag) => cleanFrontmatterValue(tag.replace(/^#/, ''), 40)).filter(Boolean).slice(0, 10)
}

/** A note as an inbox row. Nothing here is trusted: the title and labels are cleaned, and there is no web address. */
export function noteToItem(vault: VaultSetting, note: Pick<NoteSummary, 'path' | 'name' | 'mtimeMs' | 'fields'>): WorkItem {
  const title = cleanFrontmatterValue(fieldText(note.fields?.get('title')), 200) || cleanFrontmatterValue(note.name, 200) || 'Untitled'
  return {
    ref: { source: 'obsidian', vaultId: vault.id, path: note.path },
    title,
    url: '',
    state: cleanFrontmatterValue(fieldText(note.fields?.get('status')), 60) || 'note',
    reasons: ['board'],
    labels: tagsOf(note.fields),
    container: vault.name,
    updatedAt: Math.round(note.mtimeMs)
  }
}

export function vaultFor(settings: ObsidianSettings, vaultId: string): VaultSetting {
  const vault = settings.vaults.find((v) => v.id === vaultId)
  if (!vault) throw new AppError('That Obsidian vault is not in Settings → Integrations.', 'invalid')
  return vault
}

/** Notes in each vault's inbox folder whose status is one of the vault's ready values. A vault with no inbox folder is skipped. Reads only. */
export async function listObsidianWork(settings: ObsidianSettings): Promise<{ items: WorkItem[]; errors: string[] }> {
  const items: WorkItem[] = []
  const errors: string[] = []
  for (const vault of settings.vaults) {
    if (!vault.inboxFolder) continue
    try {
      const { notes } = await (await ObsidianVault.open(vault)).listNotes(vault.inboxFolder, { recursive: true, skipConflicts: true })
      for (const note of notes) if (isReady(note.fields, vault)) items.push(noteToItem(vault, note))
    } catch (error) {
      errors.push(`${vault.name}: ${error instanceof Error ? error.message : 'could not be read'}`)
    }
  }
  return { items: items.sort((a, b) => b.updatedAt - a.updatedAt), errors }
}

/** The names a note's assignee field holds: a single value or a list, each as it is compared. */
const assigneesOf = (fields: Map<string, FrontmatterValue> | undefined, field: string): string[] => {
  const raw = fields?.get(field)
  return (Array.isArray(raw) ? raw : raw === undefined ? [] : [raw]).map(normalizeAssignee).filter(Boolean)
}

/**
 * The notes autopilot may take (ADR-0109): in the folder, ready, and assigned to the chosen person. Reads only. Every part of the
 * filter must be there, and each note is read again on every scan: a header edited in Obsidian takes effect at the next look.
 */
export async function listAssignedNotes(settings: ObsidianSettings, filter: ObsidianIntakeFilter): Promise<WorkItem[]> {
  const problem = obsidianFilterProblem(filter)
  if (problem) throw new AppError(problem, 'config')
  if (!settings.enabled) throw new AppError('Obsidian is switched off.', 'config')
  const vault = vaultFor(settings, filter.vaultId)
  const ready = filter.readyValues.map(lower).filter(Boolean)
  const me = normalizeAssignee(filter.assigneeValue)
  const { notes } = await (await ObsidianVault.open(vault)).listNotes(filter.folder, { recursive: true, skipConflicts: true })
  return notes
    .filter((note) => ready.includes(statusOf(note.fields, filter.statusField)) && assigneesOf(note.fields, filter.assigneeField).includes(me))
    .map((note) => noteToItem(vault, note))
}

const INFO_VALUES_PER_FIELD = 20
const INFO_FIELDS = 40
const INFO_FOLDERS = 100

/** Folders, header fields and their values in a vault, for the pickers. A bounded scan; nothing is written. */
export async function describeVault(settings: ObsidianSettings, vaultId: string): Promise<ObsidianVaultInfo> {
  const vault = vaultFor(settings, vaultId)
  const { notes, truncated } = await (await ObsidianVault.open(vault)).listNotes('', { recursive: true, skipConflicts: true })
  const folders = new Set<string>()
  const fields = new Map<string, Set<string>>()
  for (const note of notes) {
    const slash = note.path.lastIndexOf('/')
    if (slash > 0 && folders.size < INFO_FOLDERS) folders.add(note.path.slice(0, slash))
    for (const [key, value] of note.fields ?? []) {
      const values = fields.get(key) ?? (fields.size < INFO_FIELDS ? new Set<string>() : undefined)
      if (!values) continue
      fields.set(key, values)
      for (const item of Array.isArray(value) ? value : [value]) {
        const clean = cleanFrontmatterValue(item, 80)
        if (clean && values.size < INFO_VALUES_PER_FIELD) values.add(clean)
      }
    }
  }
  return {
    vaultName: vault.name,
    folders: [...folders].sort(compareCodeUnits),
    fields: [...fields].map(([name, values]) => ({ name, values: [...values].sort(compareCodeUnits) })).sort((a, b) => compareCodeUnits(a.name, b.name)),
    truncated
  }
}

/** One note as a work item for `{{item}}`: the text after the header, read fresh and capped. */
export async function getObsidianItem(settings: ObsidianSettings, ref: NoteRef): Promise<WorkItemDetail> {
  const vault = vaultFor(settings, ref.vaultId)
  const note = await (await ObsidianVault.open(vault)).readNote(ref.path)
  const header = parseFrontmatter(note.text)
  const fields = header.ok ? header.frontmatter.fields : undefined
  const name = ref.path.replace(/\.md$/i, '').split('/').pop() ?? ref.path
  const detail = {
    item: noteToItem(vault, { path: ref.path, name, mtimeMs: note.mtimeMs, fields }),
    body: header.ok ? noteBody(note.text) : note.text,
    comments: []
  }
  return { ...detail, ...renderWorkText(detail) }
}
