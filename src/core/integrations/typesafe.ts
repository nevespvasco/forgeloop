import type { TypesafeSettings } from '@shared/domain'
import { z } from 'zod'
import { AppError } from '../errors'
import { ApiHttp, validateApiUrl } from './net'

/**
 * TypeSafe over its REST API (ADR-0066): one yes/no question about one piece of text, answered with a probability.
 * The answer is parsed with a schema and is only ever a number; nothing the service sends becomes text for a prompt,
 * a command or a template.
 */

/** The most characters of an output sent as the thing to judge. Longer outputs keep their end, where verdicts usually are. */
export const MAX_JUDGED_TEXT = 100_000
const TIMEOUT_MS = 10_000
const RETRY_DELAY_MS = 500
const MAX_RESPONSE_BYTES = 256 * 1024
const QUESTION_ID = 'condition'

export interface TypesafeDeps {
  settings(): Promise<TypesafeSettings>
  key(): Promise<string | undefined>
  fetch?: typeof fetch
  /** Tests only: no wait before the single retry. */
  retryDelayMs?: number
}

const NoulAnswer = z.object({
  answers: z.object({ [QUESTION_ID]: z.object({ type: z.literal('noul'), noul: z.number().min(0).max(1) }) })
})
const Models = z.object({ models: z.array(z.object({ name: z.string() })).default([]) })

const sleep = (ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    if (signal?.aborted || ms <= 0) return resolve()
    const timer = setTimeout(resolve, ms)
    signal?.addEventListener('abort', () => (clearTimeout(timer), resolve()), { once: true })
  })

export class TypesafeClient {
  constructor(private readonly deps: TypesafeDeps) {}

  private async http(signal?: AbortSignal): Promise<{ http: ApiHttp; settings: TypesafeSettings }> {
    const settings = await this.deps.settings()
    const base = validateApiUrl(settings.apiUrl, 'The TypeSafe API URL')
    const keyRef = { value: '' }
    const http = new ApiHttp({
      base,
      service: 'TypeSafe',
      fetch: this.deps.fetch,
      timeoutMs: TIMEOUT_MS,
      signal,
      secrets: () => [keyRef.value],
      headers: async () => {
        const key = await this.deps.key()
        if (!key) throw new AppError('No TypeSafe API key is saved. Add one in Settings → Integrations.', 'config')
        keyRef.value = key
        return { Authorization: `Bearer ${key}` }
      }
    })
    return { http, settings }
  }

  /** Checks the key and the address without asking a question. */
  async whoami(): Promise<{ account: string; warnings: string[] }> {
    const { http, settings } = await this.http()
    const parsed = Models.safeParse(await http.json({ path: '/v1/models', maxBytes: MAX_RESPONSE_BYTES }))
    if (!parsed.success) throw new AppError('TypeSafe answered with something Forgeloop does not understand. Check the API URL in Settings → Integrations.', 'bad-request')
    const known = parsed.data.models.some((m) => m.name === settings.model)
    return {
      account: `TypeSafe · ${parsed.data.models.length} model${parsed.data.models.length === 1 ? '' : 's'}`,
      warnings: known || parsed.data.models.length === 0 ? [] : [`The model "${settings.model}" is not in TypeSafe's list.`]
    }
  }

  /** One request with the single retry for a busy service or a lost connection; the caller parses the body. */
  private async post(state: unknown, questions: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> {
    const { http, settings } = await this.http(signal)
    const request = {
      method: 'POST' as const,
      path: '/v1/systemone',
      maxBytes: MAX_RESPONSE_BYTES,
      json: { model: settings.model, state, questions }
    }
    for (let attempt = 0; ; attempt++) {
      try {
        return await http.json(request)
      } catch (error) {
        if (signal?.aborted) throw new AppError('The question to TypeSafe was cancelled.', 'cancelled')
        if (attempt >= 1 || !(error instanceof AppError) || !error.retryable) throw error
        await sleep(this.deps.retryDelayMs ?? RETRY_DELAY_MS, signal)
      }
    }
  }

  /**
   * The probability, between 0 and 1, that the answer to `question` about `text` is yes. One retry for a busy service
   * or a lost connection; everything else is reported as an error for the caller to turn into a person's decision.
   */
  async noul(input: { question: string; text: string; signal?: AbortSignal }): Promise<number> {
    const question = input.question.trim()
    if (!question) throw new AppError('The question is empty.', 'invalid')
    const text = input.text.length > MAX_JUDGED_TEXT ? `[earlier text cut]\n${input.text.slice(-MAX_JUDGED_TEXT)}` : input.text
    const body = await this.post({ output: text }, { [QUESTION_ID]: { type: 'noul', instructions: question } }, input.signal)
    const parsed = NoulAnswer.safeParse(body)
    if (!parsed.success) throw new AppError('TypeSafe answered with something Forgeloop does not understand.', 'bad-request')
    return parsed.data.answers[QUESTION_ID].noul
  }

  /**
   * Several yes/no questions about the same state in one request (ADR-0067). `questions` are keyed by the caller's own ids;
   * only ids that were asked come back, each a probability. A missing or invalid answer is left out, never guessed.
   */
  async noulMany(input: { state: unknown; questions: Record<string, string>; signal?: AbortSignal }): Promise<Record<string, number>> {
    const asked = Object.entries(input.questions).filter(([, q]) => q.trim())
    if (asked.length === 0) return {}
    const body = await this.post(
      input.state,
      Object.fromEntries(asked.map(([id, q]) => [id, { type: 'noul', instructions: q.trim() }])),
      input.signal
    )
    return pickAnswers(body, asked.map(([id]) => id), z.object({ type: z.literal('noul'), noul: z.number().min(0).max(1) }), (a) => a.noul)
  }

  /**
   * A position along ordered levels (`criteria`, low to high) for one piece of state: the probability-weighted level number,
   * between 0 and the top level. Returns undefined when the answer is not usable.
   */
  async score(input: { state: unknown; question: string; criteria: readonly string[]; signal?: AbortSignal }): Promise<number | undefined> {
    if (input.criteria.length < 2 || input.criteria.length > 10) throw new AppError('A score needs between 2 and 10 levels.', 'invalid')
    const top = input.criteria.length - 1
    const body = await this.post(input.state, { [QUESTION_ID]: { type: 'score', instructions: input.question.trim(), criteria: [...input.criteria] } }, input.signal)
    const got = pickAnswers(body, [QUESTION_ID], z.object({ type: z.literal('score'), score: z.number().min(0).max(top) }), (a) => a.score)
    return got[QUESTION_ID]
  }
}

/** The answers asked for that parse with `schema`; anything else (unknown ids, wrong shape) is dropped. */
function pickAnswers<T extends z.ZodType>(body: unknown, ids: readonly string[], schema: T, value: (a: z.infer<T>) => number): Record<string, number> {
  const answers = z.object({ answers: z.record(z.string(), z.unknown()) }).safeParse(body)
  if (!answers.success) throw new AppError('TypeSafe answered with something Forgeloop does not understand.', 'bad-request')
  const out: Record<string, number> = {}
  for (const id of ids) {
    const one = schema.safeParse(answers.data.answers[id])
    if (one.success) out[id] = value(one.data)
  }
  return out
}
