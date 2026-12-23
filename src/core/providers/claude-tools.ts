import { isAbsolute, relative, sep } from 'node:path'
import { z } from 'zod'
import { isSecretFile } from '@shared/context-ignore'
import type { AgentToolCall } from '@shared/domain'
import { scrubSecrets, stripAnsi } from '../integrations/ci-logs'

/**
 * What the Claude CLI's agent did inside one call, read from the `tool_use` and `tool_result` blocks of its stream (ADR-0180): each command, read,
 * search and change, as the same `AgentToolCall` an ACP agent reports. Only a record for the person: nothing here decides anything. The blocks
 * are hostile and may hold secrets, so every text is scrubbed and capped before it leaves this file, what a credential file holds is never kept, and
 * neither is the content of a file that was only read (it is in the project already).
 */

export const MAX_CALLS = 400
export const MAX_TOOL_INPUT = 4000
export const MAX_TOOL_OUTPUT = 3000
export const MAX_CHANGE = 3000
const MAX_CHANGES = 5
/** All the text kept for one call of the CLI; past it only the titles go on. The record is stored with the run and read again while it is open. */
export const MAX_DETAIL = 300_000
/** Scrubbed text is first cut to this, wide enough that a key is never cut in two inside the part that is kept. */
const WINDOW = 8000

const Block = z.object({ type: z.string().max(64) })
const Use = z.object({ type: z.literal('tool_use'), id: z.string().min(1).max(200), name: z.string().min(1).max(200), input: z.record(z.string(), z.unknown()).catch({}) })
const Result = z.object({ type: z.literal('tool_result'), tool_use_id: z.string().min(1).max(200), is_error: z.boolean().optional().catch(undefined), content: z.unknown() })
const Line = z.object({ message: z.object({ content: z.array(z.unknown()).max(1000) }) })

const KIND: Record<string, string> = {
  Bash: 'execute', BashOutput: 'execute', KillShell: 'execute', Read: 'read', NotebookRead: 'read', LS: 'read', Glob: 'search', Grep: 'search',
  Edit: 'edit', MultiEdit: 'edit', Write: 'edit', NotebookEdit: 'edit', WebFetch: 'fetch', WebSearch: 'fetch'
}
/** What an edit writes: shown as the change itself, never again inside its input. */
const CHANGE_FIELDS = new Set(['content', 'old_string', 'new_string', 'edits', 'new_source'])
const WITHHELD = 'Not kept: it names a file that may hold credentials.'

// Control characters except tab and new line, and the invisible ones that can disguise text.
// eslint-disable-next-line no-control-regex
const INVISIBLE = /[\u0000-\u0008\u000b-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/g
const clean = (text: string): string => scrubSecrets(stripAnsi(text).replace(/\r\n?/g, '\n').replace(INVISIBLE, ''))
const head = (text: string, max: number): string => {
  const safe = clean(text.slice(0, WINDOW))
  return safe.length > max || text.length > WINDOW ? `${safe.slice(0, max)}…` : safe
}
const tail = (text: string, max: number): string => {
  const safe = clean(text.slice(-WINDOW))
  return safe.length > max || text.length > WINDOW ? `…${safe.slice(-max)}` : safe
}
const oneLine = (text: string): string => head(text, 500).replace(/\s+/g, ' ').trim()
const str = (value: unknown): string | undefined => (typeof value === 'string' && value !== '' ? value : undefined)

/** The list of credential files the app never sends (ADR-0030), for a path from anywhere: its name is what tells. */
const isCredentialPath = (path: string): boolean => isSecretFile(path, path.slice(path.lastIndexOf('/') + 1), false) !== undefined
/** A command longer than this is not searched to its end, so what it printed is not kept either. */
const MAX_SEARCHED = 50_000

/** Whether a command names a file that may hold credentials: then what it printed is not kept. */
const namesCredentials = (command: string): boolean => command.length > MAX_SEARCHED || [...new Set(command.split(/[\s"'`=:;|&<>()]+/))].some((word) => word !== '' && isCredentialPath(word))

function resultText(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content.slice(0, 50).map((c) => (c && typeof c === 'object' && typeof (c as { text?: unknown }).text === 'string' ? (c as { text: string }).text : '')).filter(Boolean).join('\n')
}

export class ClaudeToolLog {
  private readonly open = new Map<string, { call: AgentToolCall; secret: boolean }>()
  private count = 0
  private kept = 0

  /** `folder`: where the CLI works, so its files are named from there. */
  constructor(private readonly folder?: string) {}

  /** The calls one parsed `assistant` or `user` line starts or ends. A block that does not fit is dropped, never fatal. */
  read(json: unknown): AgentToolCall[] {
    const line = Line.safeParse(json)
    if (!line.success) return []
    return line.data.message.content.flatMap((raw) => {
      const type = Block.safeParse(raw)
      if (!type.success) return []
      const call = type.data.type === 'tool_use' ? this.start(raw) : type.data.type === 'tool_result' ? this.end(raw) : undefined
      return call ? [call] : []
    })
  }

  private place(path: string): string {
    if (!this.folder || !isAbsolute(path)) return path
    const inside = relative(this.folder, path)
    return inside && !inside.startsWith('..') && !isAbsolute(inside) ? inside.split(sep).join('/') : path
  }

  /** Takes a text into the record while there is room for it. */
  private keep(text: string): string | undefined {
    if (!text || this.kept + text.length > MAX_DETAIL) return undefined
    this.kept += text.length
    return text
  }

  private start(raw: unknown): AgentToolCall | undefined {
    const use = Use.safeParse(raw)
    if (!use.success || this.open.has(use.data.id) || this.count >= MAX_CALLS) return undefined
    this.count++
    const { id, name, input } = use.data
    const kind = KIND[name] ?? oneLine(name)
    const command = kind === 'execute' ? str(input.command) : undefined
    const file = str(input.file_path) ?? str(input.notebook_path) ?? (kind === 'read' ? str(input.path) : undefined)
    const secret = (file !== undefined && isCredentialPath(file)) || (command !== undefined && namesCredentials(command))
    const what = command ?? (file !== undefined ? this.place(file) : undefined) ?? str(input.pattern) ?? str(input.url) ?? str(input.query) ?? str(input.description) ?? name
    const rest = Object.entries(input).filter(([key]) => !CHANGE_FIELDS.has(key) && !(file !== undefined && ['file_path', 'notebook_path'].includes(key)))
    const asked = command ?? (rest.length ? JSON.stringify(Object.fromEntries(rest), null, 2) : '')
    const text = asked ? this.keep(head(asked, MAX_TOOL_INPUT)) : undefined
    const diffs = kind === 'edit' && file !== undefined && !secret ? this.changes(this.place(file), input) : []
    const call: AgentToolCall = {
      id,
      title: oneLine(what),
      kind,
      status: 'in_progress',
      ...(text ? { input: text } : {}),
      ...(file !== undefined ? { locations: [oneLine(this.place(file))] } : {}),
      ...(diffs.length ? { diffs } : {})
    }
    this.open.set(id, { call, secret })
    // The change comes with the end of the call: said twice, it would be stored twice.
    const { diffs: _later, ...started } = call
    return started
  }

  private changes(path: string, input: Record<string, unknown>): NonNullable<AgentToolCall['diffs']> {
    const edits = Array.isArray(input.edits) ? input.edits.slice(0, MAX_CHANGES).filter((e): e is Record<string, unknown> => !!e && typeof e === 'object') : [input]
    return edits.flatMap((e) => {
      const before = str(e.old_string)
      const after = typeof e.new_string === 'string' ? e.new_string : (str(e.content) ?? str(e.new_source))
      if (after === undefined) return []
      const oldText = before === undefined ? undefined : this.keep(head(before, MAX_CHANGE))
      const newText = after === '' ? '' : this.keep(head(after, MAX_CHANGE))
      return newText === undefined ? [] : [{ path: oneLine(path), ...(oldText ? { oldText } : {}), newText }]
    })
  }

  private end(raw: unknown): AgentToolCall | undefined {
    const result = Result.safeParse(raw)
    const started = result.success ? this.open.get(result.data.tool_use_id) : undefined
    if (!result.success || !started) return undefined
    this.open.delete(result.data.tool_use_id)
    const failed = result.data.is_error === true
    // A file that was read, or what a search found, is in the project: only what a command printed, or why a call failed, is new.
    const wanted = started.call.kind === 'execute' || failed
    const output = !wanted ? undefined : started.secret ? WITHHELD : this.keep(tail(resultText(result.data.content), MAX_TOOL_OUTPUT))
    return { ...started.call, status: failed ? 'failed' : 'completed', ...(output ? { output } : {}) }
  }
}
