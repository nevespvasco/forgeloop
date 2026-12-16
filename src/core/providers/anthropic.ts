import type { ProviderConfig } from '@shared/domain'
import { trimTrailingSlashes } from '@shared/paths'
import { AppError } from '../errors'
import { httpError, networkError } from './http'
import { fetchModelIds } from './model-list'
import { parseSse } from './sse'
import type { Chunk, GenerateRequest, ModelProvider } from './types'

const DEFAULT_BASE_URL = 'https://api.anthropic.com'
const DEFAULT_MAX_TOKENS = 8192

/** Anthropic Messages API (bring your own key), streamed over SSE. */
export class AnthropicProvider implements ModelProvider {
  readonly id: string
  readonly name: string
  readonly supportsPromptCache = true

  constructor(
    private readonly config: ProviderConfig,
    private readonly apiKey: string | undefined,
    private readonly fetchImpl: typeof fetch = fetch
  ) {
    this.id = config.id
    this.name = config.name
  }

  async listModels(signal: AbortSignal): Promise<string[]> {
    if (!this.apiKey) throw new AppError(`${this.name} has no API key. Add one in Settings → Providers.`, 'config')
    const base = trimTrailingSlashes(this.config.baseUrl || DEFAULT_BASE_URL)
    return fetchModelIds(
      this.fetchImpl,
      `${base}/v1/models?limit=100`,
      { 'x-api-key': this.apiKey, 'anthropic-version': '2023-06-01' },
      this.name,
      signal
    )
  }

  async *generate(request: GenerateRequest): AsyncGenerator<Chunk> {
    if (!this.apiKey) throw new AppError(`${this.name} has no API key. Add one in Settings → Providers.`, 'config')
    const model = request.model || this.config.defaultModel
    if (!model) throw new AppError(`${this.name} has no model selected.`, 'config')

    const maxTokens = request.maxOutputTokens ?? DEFAULT_MAX_TOKENS
    const base = trimTrailingSlashes(this.config.baseUrl || DEFAULT_BASE_URL)
    let response: Response
    try {
      response = await this.fetchImpl(`${base}/v1/messages`, {
        method: 'POST',
        signal: request.signal,
        headers: {
          'content-type': 'application/json',
          'x-api-key': this.apiKey,
          'anthropic-version': '2023-06-01'
        },
        body: JSON.stringify({
          model,
          max_tokens: maxTokens,
          stream: true,
          ...cachedParts(request),
        })
      })
    } catch (error) {
      throw networkError(error, this.name)
    }
    if (!response.ok) throw await httpError(response, this.name)
    if (!response.body) throw new AppError(`${this.name} returned an empty response.`, 'network')

    let stopReason: string | undefined
    for await (const message of parseSse(response.body)) {
      let payload: AnthropicEvent
      try {
        payload = JSON.parse(message.data) as AnthropicEvent
      } catch {
        continue
      }
      switch (payload.type) {
        case 'message_start':
          if (payload.message?.usage) yield { type: 'usage', usage: inputUsage(payload.message.usage) }
          break
        case 'content_block_delta':
          if (payload.delta?.type === 'text_delta' && payload.delta.text) yield { type: 'text', text: payload.delta.text }
          break
        case 'message_delta':
          if (payload.delta?.stop_reason) stopReason = payload.delta.stop_reason
          if (payload.usage?.output_tokens !== undefined) yield { type: 'usage', usage: { outputTokens: payload.usage.output_tokens } }
          break
        case 'error':
          throw new AppError(
            `${this.name}: ${payload.error?.message ?? 'stream error'}`,
            payload.error?.type === 'overloaded_error' ? 'overloaded' : 'unknown',
            { retryable: payload.error?.type === 'overloaded_error' }
          )
      }
    }
    // A reply that hit the output limit is cut in the middle of a file or a sentence. Passing it on as finished
    // would apply broken code, so the step fails and says why. Usage was already reported above.
    if (stopReason === 'max_tokens' || stopReason === 'model_context_window_exceeded')
      throw new AppError(
        `${this.name}: the answer was cut off at the output limit (${maxTokens} tokens) and is incomplete. Split the step into smaller ones or ask for a shorter answer.`,
        'truncated'
      )
  }
}

const EPHEMERAL = { type: 'ephemeral' } as const

/**
 * `system` and `messages` for the request. With a cache hint, one breakpoint goes at the end of the part that stays the same; it
 * also covers everything before it, because the cache works on the whole prefix (system, then messages). Text and order are
 * exactly what they would be without the hint: the hint only splits the text into two blocks.
 */
function cachedParts(request: GenerateRequest): { system?: unknown; messages: unknown[] } {
  const n = request.cache?.promptChars
  if (n !== undefined && n > 0 && n <= request.prompt.length) {
    const head = request.prompt.slice(0, n)
    const rest = request.prompt.slice(n)
    return {
      ...(request.system ? { system: request.system } : {}),
      messages: [{ role: 'user', content: rest ? [{ type: 'text', text: head, cache_control: EPHEMERAL }, { type: 'text', text: rest }] : [{ type: 'text', text: head, cache_control: EPHEMERAL }] }]
    }
  }
  if (request.cache?.system && request.system)
    return { system: [{ type: 'text', text: request.system, cache_control: EPHEMERAL }], messages: [{ role: 'user', content: request.prompt }] }
  return { ...(request.system ? { system: request.system } : {}), messages: [{ role: 'user', content: request.prompt }] }
}

/**
 * `input_tokens` counts only what comes after the last cache breakpoint; cache reads and writes are reported next to it.
 * The whole input is the sum of the three, and the cached parts are kept so the price can tell them apart.
 */
function inputUsage(u: AnthropicUsage): { inputTokens: number; cacheReadTokens?: number; cacheWriteTokens?: number } {
  const read = u.cache_read_input_tokens ?? 0
  const write = u.cache_creation_input_tokens ?? 0
  return {
    inputTokens: (u.input_tokens ?? 0) + read + write,
    ...(read > 0 ? { cacheReadTokens: read } : {}),
    ...(write > 0 ? { cacheWriteTokens: write } : {})
  }
}

interface AnthropicUsage {
  input_tokens?: number
  cache_creation_input_tokens?: number
  cache_read_input_tokens?: number
}

interface AnthropicEvent {
  type: string
  message?: { usage?: AnthropicUsage }
  delta?: { type?: string; text?: string; stop_reason?: string | null }
  usage?: { output_tokens?: number }
  error?: { type?: string; message?: string }
}
