import { createHash } from 'node:crypto'
import type { ObsidianSettings, WorkItemRef } from '@shared/domain'
import { cleanFrontmatterValue, renderFrontmatter } from '@shared/frontmatter'
import { inertForObsidian, safeNoteName } from '@shared/obsidian-markdown'
import { AppError } from '../errors'
import { getObsidianItem, listAssignedNotes, statusOf, vaultFor } from './obsidian-work'
import { ObsidianVault } from './obsidian'
import { parseFrontmatter } from '@shared/frontmatter'

type NoteRef = Extract<WorkItemRef, { source: 'obsidian' }>

/** Where the edition looks: one folder of one vault, for the notes of one person (ADR-0109). Every part is required to take a task. */
export interface ObsidianSourceConfig {
  vaultId?: string
  folder?: string
  statusField?: string
  assigneeField?: string
  assigneeValue?: string
}

export interface ObsidianTask {
  id: string
  ref: NoteRef
  title: string
  /** The note's text after its header, capped. Hostile: feeds `{{item}}` and a question, never a command. */
  text: string
  /** The note's tags (hostile text: only compared). */
  labels: string[]
}

const BODY_CAP = 6000

/**
 * A task's id in the edition: a hash of the vault and the path. A note that is renamed or moved is a new task (and the old one
 * stops being listed); this is said in the setup, and keeps an id free of the characters a path may hold.
 */
export const obsidianTaskId = (ref: Pick<NoteRef, 'vaultId' | 'path'>): string => `OBS-${createHash('sha256').update(`${ref.vaultId}\0${ref.path.normalize('NFC')}`).digest('hex').slice(0, 16)}`

/**
 * The edition's side of a vault (ADR-0109): it reads the tasks like the assisted app does, and it is the only code that writes
 * one: a task moves by rewriting its one `status` line (checked against the note's hash, the body never touched), and a follow-up
 * is a new note that carries no status and no assignee, so nothing ever picks it up by itself.
 */
export class ObsidianEditionClient {
  constructor(private readonly deps: { settings: () => Promise<ObsidianSettings> }) {}

  private async open(vaultId: string): Promise<{ vault: ObsidianVault; settings: ObsidianSettings }> {
    const settings = await this.deps.settings()
    if (!settings.enabled) throw new AppError('Obsidian is switched off. Turn it on in Settings → Integrations → Obsidian.', 'config')
    return { vault: await ObsidianVault.open(vaultFor(settings, vaultId)), settings }
  }

  private requireSource(source: ObsidianSourceConfig): Required<ObsidianSourceConfig> {
    const { vaultId, folder, assigneeField, assigneeValue } = source
    if (!vaultId || !folder?.trim()) throw new AppError('Choose the vault and the folder of the tasks in the project setup.', 'config')
    if (!assigneeField?.trim() || !assigneeValue?.trim()) throw new AppError('Say whose tasks to take: the assignee field and the name in it are required.', 'config')
    return { vaultId, folder, statusField: source.statusField?.trim() || 'status', assigneeField, assigneeValue }
  }

  /** Ready notes of the person in the folder, the one that waited longest first. */
  async listReady(source: ObsidianSourceConfig, readyStates: readonly string[]): Promise<ObsidianTask[]> {
    const s = this.requireSource(source)
    const settings = await this.deps.settings()
    const items = await listAssignedNotes(settings, { ...s, readyValues: [...readyStates] })
    const tasks: ObsidianTask[] = []
    for (const item of [...items].sort((a, b) => a.updatedAt - b.updatedAt)) {
      if (item.ref.source !== 'obsidian') continue
      const detail = await getObsidianItem(settings, item.ref).catch(() => undefined)
      tasks.push({ id: obsidianTaskId(item.ref), ref: item.ref, title: item.title, text: (detail?.body ?? '').slice(0, BODY_CAP), labels: item.labels.slice(0, 50) })
    }
    return tasks
  }

  /**
   * The note a link in a task names, found by its file name anywhere under the tasks folder (the way Obsidian finds `[[name]]`), and its
   * state as it is now. Reads only: nothing is written. `found: false` when no note has that name; a name is a title, never a path.
   */
  async resolveLink(source: ObsidianSourceConfig, name: string): Promise<{ found: false } | { found: true; id: string; ref: NoteRef; state: string }> {
    const { vaultId, folder } = source
    if (!vaultId || !folder?.trim()) throw new AppError('Choose the vault and the folder of the tasks in the project setup.', 'config')
    const { vault } = await this.open(vaultId)
    const want = name.normalize('NFC').toLowerCase()
    const { notes } = await vault.listNotes(folder, { recursive: true })
    // The way Obsidian finds `[[name]]`, then a key a note carries (`id: MR-002`, or a title that starts with it: "MR-002 - ..."), so a task
    // that only says `Depende de: MR-002` finds the note too.
    const key = /^[A-Z][A-Z0-9]{1,9}-\d{1,7}$/i.test(name)
    const hit =
      notes.find((n) => n.name.normalize('NFC').toLowerCase() === want) ??
      (key ? notes.find((n) => statusOf(n.fields, 'id') === want) ?? notes.find((n) => n.name.normalize('NFC').toLowerCase().startsWith(`${want} `) || n.name.normalize('NFC').toLowerCase().startsWith(`${want}-`)) : undefined)
    if (!hit) return { found: false }
    const ref: NoteRef = { source: 'obsidian', vaultId, path: hit.path }
    return { found: true, id: obsidianTaskId(ref), ref, state: cleanFrontmatterValue(statusOf(hit.fields, source.statusField?.trim() || 'status'), 60) }
  }

  /** The note's status as it is now, read fresh (a hand edit in Obsidian counts). Empty when the note is gone. */
  async currentState(ref: NoteRef, statusField: string): Promise<string> {
    const { vault } = await this.open(ref.vaultId)
    const note = await vault.readNote(ref.path).catch(() => undefined)
    if (!note) return ''
    const header = parseFrontmatter(note.text)
    return header.ok ? cleanFrontmatterValue(statusOf(header.frontmatter.fields, statusField), 60) : ''
  }

  /** Rewrites the status line and nothing else. Refuses when the note changed meanwhile or the value cannot be written as one line. */
  async moveTo(ref: NoteRef, statusField: string, state: string): Promise<void> {
    const { vault } = await this.open(ref.vaultId)
    await vault.setField(ref.path, statusField, cleanFrontmatterValue(state, 120))
  }

  /** A new note next to the tasks, linked to the original. No status and no assignee: it is for a person to triage. Returns its path. */
  async createFollowUp(ref: NoteRef, folder: string, title: string, body: string): Promise<string> {
    const original = ref.path.replace(/\.md$/i, '').split('/').pop() ?? ''
    return this.writeFollowUp(ref.vaultId, folder, title, body, `[[${cleanFrontmatterValue(original, 120).replace(/[[\]|#^]/g, ' ')}]]`)
  }

  /**
   * A follow-up of a task that lives in another tool (ADR-0136), in a vault and folder the project chose. Same rules as above: no status,
   * no assignee, inert text. The original is named in the header as plain text (its id), never as a link into the vault.
   */
  async createFollowUpIn(vaultId: string, folder: string, title: string, body: string, originId: string): Promise<string> {
    return this.writeFollowUp(vaultId, folder, title, body, cleanFrontmatterValue(originId, 120).replace(/[[\]|#^]/g, ' ').trim())
  }

  private async writeFollowUp(vaultId: string, folder: string, title: string, body: string, origin: string): Promise<string> {
    const { vault } = await this.open(vaultId)
    const subject = cleanFrontmatterValue(title, 120) || 'Follow-up'
    const header = renderFrontmatter({ 'created-by': 'forgeloop', ...(origin ? { 'follow-up-of': origin } : {}) })
    const created = await vault.createNote(folder, safeNoteName(`Follow-up - ${subject}`), `${header}\n# ${subject}\n\n${inertForObsidian(body.slice(0, 20_000))}\n`)
    return created.path
  }
}
