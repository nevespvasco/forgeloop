/**
 * What the app accepts from an ACP agent (ADR-0053). The agent is a program the user installed, but what it sends is model
 * output: every field is validated here with our own schemas, strings are capped, and anything that does not fit is dropped
 * instead of being trusted. The SDK has already parsed the JSON-RPC envelope; this is the second, stricter pass.
 */
import { z } from 'zod'
import type { AgentPlanEntry, AgentToolCall } from '@shared/domain'
import type { ToolKind } from '../../policy/decide'

/** Longest text kept from one message chunk. */
export const MAX_CHUNK_CHARS = 256 * 1024
const MAX_TITLE_CHARS = 500
const MAX_INPUT_CHARS = 2000
const MAX_LOCATIONS = 20
const MAX_OPTIONS = 12
/** Largest JSON-RPC message the connection reads; a bigger one ends the call. */
export const MAX_MESSAGE_BYTES = 4 * 1024 * 1024

const TOOL_KINDS: readonly ToolKind[] = ['read', 'edit', 'delete', 'move', 'search', 'execute', 'think', 'fetch', 'switch_mode', 'other']
const STATUSES = ['pending', 'in_progress', 'completed', 'failed'] as const

const cap = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n)}…` : s)
/** One line, control characters removed, so it can be shown and logged safely. */
// eslint-disable-next-line no-control-regex
const oneLine = (s: string, n: number): string => cap(s.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim(), n)

const KindSchema = z.string().transform((k): ToolKind => (TOOL_KINDS.includes(k as ToolKind) ? (k as ToolKind) : 'other'))
const StatusSchema = z.enum(STATUSES).optional().catch(undefined)

/** The part of a tool call's input worth showing: a command, a path or a URL, else a short JSON. */
export function inputLine(raw: unknown): string | undefined {
  if (raw === undefined || raw === null) return undefined
  if (typeof raw === 'string') return oneLine(raw, MAX_INPUT_CHARS)
  if (typeof raw === 'object') {
    const o = raw as Record<string, unknown>
    for (const key of ['command', 'cmd', 'file_path', 'path', 'url', 'query']) {
      const v = o[key]
      if (typeof v === 'string' && v) return oneLine(v, MAX_INPUT_CHARS)
      if (Array.isArray(v) && v.every((x) => typeof x === 'string')) return oneLine(v.join(' '), MAX_INPUT_CHARS)
    }
    try {
      return oneLine(JSON.stringify(raw) ?? '', MAX_INPUT_CHARS)
    } catch {
      return undefined
    }
  }
  return oneLine(String(raw), MAX_INPUT_CHARS)
}

const ToolCallFields = z.looseObject({
  toolCallId: z.string().min(1).max(200),
  title: z.string().optional(),
  kind: KindSchema.optional(),
  status: StatusSchema,
  locations: z.array(z.looseObject({ path: z.string() })).optional().catch(undefined),
  rawInput: z.unknown().optional(),
  content: z.array(z.looseObject({ type: z.string() })).optional().catch(undefined)
})

const MAX_PLAN_ENTRIES = 50
const MAX_PLAN_CHARS = 300
const MAX_DIFFS = 10
const MAX_DIFF_CHARS = 20_000
const DiffContent = z.looseObject({ type: z.literal('diff'), path: z.string(), oldText: z.string().nullish(), newText: z.string() })
const TerminalContent = z.looseObject({ type: z.literal('terminal'), terminalId: z.string().min(1).max(200) })

/** The terminals a tool call's content points at. */
export function terminalIdsOf(content: readonly unknown[] | undefined): string[] {
  return (content ?? []).flatMap((c) => {
    const t = TerminalContent.safeParse(c)
    return t.success ? [t.data.terminalId] : []
  })
}

function diffsOf(content: readonly unknown[] | undefined): { diffs?: NonNullable<AgentToolCall['diffs']> } {
  const diffs = (content ?? []).flatMap((c) => {
    const d = DiffContent.safeParse(c)
    if (!d.success) return []
    return [{ path: oneLine(d.data.path, 500), ...(d.data.oldText ? { oldText: cap(d.data.oldText, MAX_DIFF_CHARS) } : {}), newText: cap(d.data.newText, MAX_DIFF_CHARS) }]
  })
  return diffs.length ? { diffs: diffs.slice(0, MAX_DIFFS) } : {}
}

function toToolCall(fields: z.infer<typeof ToolCallFields>): AgentToolCall {
  return {
    id: fields.toolCallId,
    title: oneLine(fields.title ?? '', MAX_TITLE_CHARS),
    ...(fields.kind ? { kind: fields.kind } : {}),
    ...(fields.status ? { status: fields.status } : {}),
    ...(fields.locations?.length ? { locations: fields.locations.slice(0, MAX_LOCATIONS).map((l) => oneLine(l.path, 500)) } : {}),
    ...(inputLine(fields.rawInput) ? { input: inputLine(fields.rawInput) as string } : {}),
    ...diffsOf(fields.content)
  }
}

const TextContent = z.looseObject({ type: z.literal('text'), text: z.string() })
const UpdateSchema = z.discriminatedUnion('sessionUpdate', [
  z.looseObject({ sessionUpdate: z.literal('agent_message_chunk'), content: TextContent.or(z.looseObject({ type: z.string() })) }),
  z.looseObject({ sessionUpdate: z.literal('agent_thought_chunk'), content: TextContent.or(z.looseObject({ type: z.string() })) }),
  z.looseObject({ sessionUpdate: z.literal('tool_call') }).extend(ToolCallFields.shape),
  z.looseObject({ sessionUpdate: z.literal('tool_call_update') }).extend(ToolCallFields.shape),
  z.looseObject({
    sessionUpdate: z.literal('plan'),
    entries: z.array(z.looseObject({ content: z.string(), status: z.string().optional() })).max(200)
  }),
  z.looseObject({
    sessionUpdate: z.literal('usage_update'),
    cost: z.looseObject({ amount: z.number().finite().min(0), currency: z.string().max(10) }).nullish().catch(undefined),
    used: z.number().finite().min(0).optional().catch(undefined),
    size: z.number().finite().positive().optional().catch(undefined)
  })
])

export type AgentUpdate =
  | { kind: 'text'; text: string }
  | { kind: 'thought'; text: string }
  | { kind: 'tool'; call: AgentToolCall; terminalIds: string[] }
  | { kind: 'cost'; amount: number; currency: string }
  | { kind: 'context'; used: number; size: number }
  | { kind: 'plan'; entries: AgentPlanEntry[] }

/** The one update a message carries, or `null` for one we do not use or that is not valid. */
export function parseUpdate(raw: unknown): AgentUpdate | null {
  const parsed = UpdateSchema.safeParse(raw)
  if (!parsed.success) return null
  const u = parsed.data
  switch (u.sessionUpdate) {
    case 'agent_message_chunk':
    case 'agent_thought_chunk': {
      const content = u.content as { type: string; text?: string }
      if (content.type !== 'text' || typeof content.text !== 'string') return null
      return { kind: u.sessionUpdate === 'agent_message_chunk' ? 'text' : 'thought', text: cap(content.text, MAX_CHUNK_CHARS) }
    }
    case 'tool_call':
    case 'tool_call_update':
      return { kind: 'tool', call: toToolCall(u as unknown as z.infer<typeof ToolCallFields>), terminalIds: terminalIdsOf((u as { content?: unknown[] }).content) }
    case 'plan': {
      const entries = (u as { entries: { content: string; status?: string }[] }).entries.slice(0, MAX_PLAN_ENTRIES).map((e): AgentPlanEntry => ({
        content: oneLine(e.content, MAX_PLAN_CHARS),
        status: e.status === 'completed' || e.status === 'in_progress' ? e.status : 'pending'
      }))
      return { kind: 'plan', entries }
    }
    case 'usage_update': {
      const { cost, used, size } = u as { cost?: { amount: number; currency: string } | null; used?: number; size?: number }
      if (cost) return { kind: 'cost', amount: cost.amount, currency: cost.currency }
      return used !== undefined && size !== undefined ? { kind: 'context', used, size } : null
    }
  }
}

const PermissionSchema = z.looseObject({
  toolCall: ToolCallFields,
  options: z
    .array(z.looseObject({ optionId: z.string().min(1).max(200), name: z.string().optional(), kind: z.string() }))
    .max(MAX_OPTIONS)
})

export interface ParsedPermission {
  tool: string
  toolKind: ToolKind
  text: string
  options: { optionId: string; kind: string }[]
}

/** A permission request, or `null` when it is not valid (the caller then answers "cancelled"). */
export function parsePermission(raw: unknown): ParsedPermission | null {
  const parsed = PermissionSchema.safeParse(raw)
  if (!parsed.success) return null
  const { toolCall, options } = parsed.data
  const call = toToolCall(toolCall)
  const toolKind: ToolKind = (toolCall.kind as ToolKind | undefined) ?? 'other'
  return {
    tool: call.kind ?? 'tool',
    toolKind,
    text: call.input ?? (call.title || call.kind || 'tool call'),
    options: options.map((o) => ({ optionId: o.optionId, kind: o.kind }))
  }
}

/** The option to answer with. Never an "always" option: what to remember is the app's decision, not the agent's (ADR-0053). */
export function pickOption(options: readonly { optionId: string; kind: string }[], allow: boolean): string | undefined {
  return options.find((o) => o.kind === (allow ? 'allow_once' : 'reject_once'))?.optionId
}
