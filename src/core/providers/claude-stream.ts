import { z } from 'zod'
import type { QuotaWindow } from '@shared/spend'
import { autoCompactWindow } from '@shared/claude-cli-windows'
import { ClaudeToolLog } from './claude-tools'
import type { Chunk } from './types'

/**
 * Reads the Claude CLI's `--output-format stream-json` output: one JSON object per line. From it the app takes the final
 * answer, the real token counts and cost, what the agent did (`claude-tools.ts`), and the subscription limits (`rate_limit_event`). Everything on these lines comes
 * from another program, so each line is parsed against a schema, capped, and dropped when it does not fit: a bad line
 * never fails the run (ADR-0069).
 */

/** A line longer than this is skipped whole (a huge tool result, say): the lines the app needs are small. */
const MAX_LINE = 1_000_000
/** What the app keeps of output that was not JSON at all (an older CLI, an error page), to show as the answer. */
const MAX_RAW = 1_000_000

const count = z.number().finite().nonnegative().optional().catch(undefined)
const text = z.string().max(64).optional().catch(undefined)

const ResultLine = z.object({
  type: z.literal('result'),
  is_error: z.boolean().optional().catch(undefined),
  result: z.string().optional().catch(undefined),
  total_cost_usd: count,
  num_turns: count,
  duration_ms: count,
  duration_api_ms: count,
  usage: z
    .object({
      input_tokens: count, output_tokens: count, cache_creation_input_tokens: count, cache_read_input_tokens: count,
      cache_creation: z.object({ ephemeral_5m_input_tokens: count, ephemeral_1h_input_tokens: count }).optional().catch(undefined)
    })
    .optional()
    .catch(undefined),
  /** Per model, for the whole session (cumulative across resumes): only the size of the context window is read from it. */
  modelUsage: z
    .record(z.string().max(200), z.object({ contextWindow: count }).catch({ contextWindow: undefined }))
    .optional()
    .catch(undefined)
})

/** The CLI's session id: it goes back on the command line (`--resume`), so nothing but a UUID is ever taken. */
export const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

const InitLine = z.object({ type: z.literal('system'), subtype: z.literal('init'), session_id: z.string().max(64).optional().catch(undefined) })

/**
 * The CLI compacted the conversation (ADR-0133). Its fields are not documented: only a token count and how it was triggered are read,
 * each dropped when it does not fit.
 */
const CompactLine = z.object({
  type: z.literal('system'),
  subtype: z.literal('compact_boundary'),
  compact_metadata: z
    .object({ trigger: z.enum(['auto', 'manual']).optional().catch(undefined), pre_tokens: count })
    .optional()
    .catch(undefined)
})

/** One model turn: its usage says how full the context was when it answered, and its model which window applies. */
const AssistantLine = z.object({
  type: z.literal('assistant'),
  message: z.object({
    model: z.string().max(200).optional().catch(undefined),
    usage: z.object({ input_tokens: count, cache_creation_input_tokens: count, cache_read_input_tokens: count }).optional().catch(undefined)
  })
})

const WindowInfo = z.object({ utilization: count, resetsAt: count, status: text })

const RateLimitLine = z.object({
  type: z.literal('rate_limit_event'),
  rate_limit_info: z.object({
    status: text,
    resetsAt: count,
    rateLimitType: text,
    unifiedWindows: z.record(z.string().max(64), WindowInfo).optional().catch(undefined)
  })
})

const TypeOnly = z.object({ type: z.string() })

function statusOf(raw: string | undefined, used: number | undefined): QuotaWindow['status'] {
  if (raw === 'rejected' || raw === 'blocked') return 'blocked'
  if (raw === 'allowed_warning' || raw === 'warning') return 'warning'
  if (used !== undefined) return used >= 1 ? 'blocked' : used >= 0.8 ? 'warning' : 'ok'
  return 'ok'
}

/** The CLI names windows `five_hour`, `seven_day` and `seven_day_<model>`; anything else is not a limit the app shows. */
function kindOf(name: string): Pick<QuotaWindow, 'kind' | 'label'> | undefined {
  if (name === 'five_hour') return { kind: 'five-hour' }
  if (name === 'seven_day') return { kind: 'weekly' }
  const model = /^seven_day_([a-z0-9_]{1,32})$/.exec(name)?.[1]
  return model ? { kind: 'weekly-model', label: model.replaceAll('_', ' ') } : undefined
}

/** Epoch seconds to an ISO time; undefined for anything that is not a plausible date. */
function isoFromSeconds(seconds: number | undefined): string | undefined {
  if (seconds === undefined) return undefined
  const date = new Date(seconds * 1000)
  return Number.isFinite(date.getTime()) && date.getFullYear() < 2200 ? date.toISOString() : undefined
}

function windowFrom(name: string, info: z.infer<typeof WindowInfo>): QuotaWindow | undefined {
  const kind = kindOf(name)
  if (!kind) return undefined
  const usedFraction = info.utilization === undefined ? undefined : Math.min(info.utilization, 10)
  const resetsAt = isoFromSeconds(info.resetsAt)
  return { ...kind, ...(usedFraction !== undefined ? { usedFraction } : {}), ...(resetsAt ? { resetsAt } : {}), status: statusOf(info.status, usedFraction), source: 'provider' }
}

export function quotaWindows(line: z.infer<typeof RateLimitLine>): QuotaWindow[] {
  const info = line.rate_limit_info
  const windows = Object.entries(info.unifiedWindows ?? {}).flatMap(([name, w]) => {
    const window = windowFrom(name, w)
    return window ? [window] : []
  })
  if (windows.length || !info.rateLimitType) return windows
  // An older CLI names only the window that matters now, without its utilization.
  const only = windowFrom(info.rateLimitType, { resetsAt: info.resetsAt, status: info.status, utilization: undefined })
  return only ? [only] : []
}

export interface ClaudeStreamOptions {
  /** Whether the cost the CLI reports goes into the usage. Not on a subscription: it is what the tokens would cost on the API, not what was paid. */
  reportCost: boolean
  /**
   * The call continues a session. The CLI's `total_cost_usd` is then the whole session's, so only what it grew by is this call's:
   * `costBefore` is the session's total after the last call. Unknown (the app restarted), no cost is reported and the engine prices
   * the tokens itself. Token counts in `usage` are already per call.
   */
  resumed?: { costBefore?: number }
  /** The provider's own arguments: a `--autocompact` there sets the window the CLI compacts at (ADR-0133). */
  providerArgs?: readonly string[]
  /** The folder the CLI works in: the files its tools name are shown from there. */
  folder?: string
}

/** Turns the CLI's stdout, in the pieces it arrives in, into chunks. */
export class ClaudeStreamParser {
  private buffer = ''
  private skipping = false
  private raw = ''
  /** The final answer arrived: usage came with it, so the caller has nothing to estimate. */
  sawResult = false
  /** The CLI said the run failed; set only when that came as a result line. */
  error: string | undefined
  /** The session's id as the CLI announced it (checked to be a UUID). */
  sessionId: string | undefined
  /** The session's total cost as the CLI last reported it: what the next resumed call subtracts. */
  sessionCost: number | undefined
  private contextUsed = 0
  private firstRead: number | undefined
  private model: string | undefined

  private readonly tools: ClaudeToolLog

  constructor(private readonly options: ClaudeStreamOptions) {
    this.tools = new ClaudeToolLog(options.folder)
  }

  push(piece: string): Chunk[] {
    const out: Chunk[] = []
    this.buffer += piece
    let at: number
    while ((at = this.buffer.indexOf('\n')) !== -1) {
      const line = this.buffer.slice(0, at)
      this.buffer = this.buffer.slice(at + 1)
      if (this.skipping) this.skipping = false
      else this.line(line, out)
    }
    if (this.buffer.length > MAX_LINE) {
      this.buffer = ''
      this.skipping = true
    }
    return out
  }

  /** Call once stdout has ended. A last line without a newline is read; output that was not stream-json at all becomes the answer. */
  end(): Chunk[] {
    const out: Chunk[] = []
    if (!this.skipping && this.buffer.trim()) this.line(this.buffer, out)
    this.buffer = ''
    if (!this.sawResult && this.raw.trim()) out.push({ type: 'text', text: this.raw })
    return out
  }

  /** This call's cost: the session's total on a new session, what the total grew by on a resumed one, nothing when that is unknown. */
  private callCost(total: number | undefined): number | undefined {
    if (!this.options.reportCost || total === undefined) return undefined
    const resumed = this.options.resumed
    if (!resumed) return total
    return resumed.costBefore === undefined ? undefined : Math.max(0, total - resumed.costBefore)
  }

  private line(line: string, out: Chunk[]): void {
    const trimmed = line.trim()
    if (!trimmed) return
    let json: unknown
    try {
      json = JSON.parse(trimmed)
    } catch {
      if (this.raw.length < MAX_RAW) this.raw += `${line}\n`
      return
    }
    const kind = TypeOnly.safeParse(json)
    if (!kind.success) return
    if (kind.data.type === 'system') {
      const compact = CompactLine.safeParse(json)
      if (compact.success) {
        const m = compact.data.compact_metadata
        out.push({ type: 'compacted', ...(m?.trigger ? { trigger: m.trigger } : {}), ...(m?.pre_tokens ? { preTokens: Math.round(m.pre_tokens) } : {}) })
        return
      }
      const init = InitLine.safeParse(json)
      const id = init.success ? init.data.session_id?.toLowerCase() : undefined
      if (id && SESSION_ID.test(id)) this.sessionId = id
      return
    }
    if (kind.data.type === 'assistant') {
      const turn = AssistantLine.safeParse(json)
      const u = turn.success ? turn.data.message.usage : undefined
      if (u) this.contextUsed = (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0)
      if (u?.cache_read_input_tokens !== undefined) this.firstRead ??= u.cache_read_input_tokens
      if (turn.success && turn.data.message.model) this.model = turn.data.message.model
    }
    // What the agent did goes on the record. What it says between its tools is not the answer: only the result line is.
    if (kind.data.type === 'assistant' || kind.data.type === 'user') {
      for (const call of this.tools.read(json)) out.push({ type: 'tool', call })
      return
    }
    if (kind.data.type === 'result') {
      const result = ResultLine.safeParse(json)
      if (!result.success) return
      this.sawResult = true
      const r = result.data
      if (r.is_error) this.error = r.result?.slice(0, 2000) || 'The CLI reported an error.'
      else if (r.result) out.push({ type: 'text', text: r.result })
      if (r.usage) {
        const read = r.usage.cache_read_input_tokens ?? 0
        const write = r.usage.cache_creation_input_tokens ?? 0
        const input = (r.usage.input_tokens ?? 0) + write + read
        const cost = this.callCost(r.total_cost_usd)
        const lifetimes = r.usage.cache_creation
        const measured = Object.fromEntries(
          Object.entries({
            cacheWrite5mTokens: lifetimes?.ephemeral_5m_input_tokens,
            cacheWrite1hTokens: lifetimes?.ephemeral_1h_input_tokens,
            durationMs: r.duration_ms === undefined ? undefined : Math.round(r.duration_ms),
            apiDurationMs: r.duration_api_ms === undefined ? undefined : Math.round(r.duration_api_ms),
            firstCacheReadTokens: this.firstRead
          }).filter(([, value]) => value !== undefined)
        )
        out.push({
          type: 'usage',
          usage: { inputTokens: input, outputTokens: r.usage.output_tokens ?? 0, ...(read > 0 ? { cacheReadTokens: read } : {}), ...(write > 0 ? { cacheWriteTokens: write } : {}), ...(r.num_turns ? { turns: Math.round(r.num_turns) } : {}), ...measured, ...(cost !== undefined ? { costUsd: cost } : {}) }
        })
      }
      if (r.total_cost_usd !== undefined) this.sessionCost = r.total_cost_usd
      const windows = Object.values(r.modelUsage ?? {}).flatMap((m) => (m.contextWindow ? [m.contextWindow] : []))
      if (this.contextUsed > 0 && windows.length) {
        const size = Math.max(...windows)
        out.push({ type: 'context', used: this.contextUsed, size, compactWindow: autoCompactWindow(this.model, size, this.options.providerArgs) })
      }
    } else if (kind.data.type === 'rate_limit_event') {
      const limit = RateLimitLine.safeParse(json)
      const windows = limit.success ? quotaWindows(limit.data) : []
      if (windows.length) out.push({ type: 'quota', windows })
    }
  }
}
