import type { ProviderConfig } from '@shared/domain'
import { trimTrailingSlashes } from '@shared/paths'
import { AppError } from '../errors'
import { httpError, networkError } from './http'
import { fetchModelIds } from './model-list'
import { parseSse } from './sse'
import type { Chunk, GenerateRequest, ModelProvider } from './types'

/**
 * Any server that speaks the OpenAI chat-completions protocol: OpenAI, Ollama, LM Studio,
 * vLLM, OpenRouter, gateways... A key is optional (local servers).
 */
export class OpenAICompatibleProvider implements ModelProvider {
  readonly id: string
  readonly name: string

  constructor(
    private readonly config: ProviderConfig,
    private readonly apiKey: string | undefined,
    private readonly fetchImpl: typeof fetch = fetch
  ) {
    this.id = config.id
    this.name = config.name
  }

  /** `GET {baseUrl}/models`: OpenAI, Ollama (`/v1/models`), LM Studio and vLLM all answer it. A key is sent only if one exists. */
  async listModels(signal: AbortSignal): Promise<string[]> {
    if (!this.config.baseUrl) throw new AppError(`${this.name} has no base URL.`, 'config')
    const base = trimTrailingSlashes(this.config.baseUrl)
    return fetchModelIds(this.fetchImpl, `${base}/models`, this.apiKey ? { authorization: `Bearer ${this.apiKey}` } : {}, this.name, signal)
  }

  async *generate(request: GenerateRequest): AsyncGenerator<Chunk> {
    if (this.config.requiresKey && !this.apiKey)
      throw new AppError(`${this.name} has no API key. Add one in Settings → Providers.`, 'config')
    const model = request.model || this.config.defaultModel
    if (!model) throw new AppError(`${this.name} has no model selected.`, 'config')
    if (!this.config.baseUrl) throw new AppError(`${this.name} has no base URL.`, 'config')

    const base = trimTrailingSlashes(this.config.baseUrl)
    const messages = [
      ...(request.system ? [{ role: 'system', content: request.system }] : []),
      { role: 'user', content: request.prompt }
    ]
    let response: Response
    try {
      response = await this.fetchImpl(`${base}/chat/completions`, {
        method: 'POST',
        signal: request.signal,
        headers: {
          'content-type': 'application/json',
          ...(this.apiKey ? { authorization: `Bearer ${this.apiKey}` } : {})
        },
        body: JSON.stringify({ model, messages, stream: true, stream_options: { include_usage: true } })
      })
    } catch (error) {
      throw networkError(error, this.name)
    }
    if (!response.ok) throw await httpError(response, this.name)
    if (!response.body) throw new AppError(`${this.name} returned an empty response.`, 'network')

    let finish: string | undefined
    for await (const message of parseSse(response.body)) {
      if (message.data.trim() === '[DONE]') break
      let payload: OpenAIChunk
      try {
        payload = JSON.parse(message.data) as OpenAIChunk
      } catch {
        continue
      }
      if (payload.error) throw new AppError(`${this.name}: ${payload.error.message ?? 'stream error'}`, 'unknown')
      const reason = payload.choices?.[0]?.finish_reason
      if (reason) finish = reason
      const text = payload.choices?.[0]?.delta?.content
      if (text) yield { type: 'text', text }
      if (payload.usage)
        yield {
          type: 'usage',
          usage: {
            inputTokens: payload.usage.prompt_tokens ?? 0,
            outputTokens: payload.usage.completion_tokens ?? 0,
            // `prompt_tokens` already includes the cached part; OpenAI-style servers that do not report it simply leave this out.
            ...(cached(payload.usage) > 0 ? { cacheReadTokens: cached(payload.usage) } : {})
          }
        }
    }
    if (finish === 'length')
      throw new AppError(
        `${this.name}: the answer was cut off at the model's output limit and is incomplete. Split the step into smaller ones or ask for a shorter answer.`,
        'truncated'
      )
  }
}

type OpenAIUsage = { prompt_tokens?: number; completion_tokens?: number; prompt_tokens_details?: { cached_tokens?: number } | null }

/** Cached tokens, never more than the prompt had: a hostile or broken server cannot make the input negative. */
const cached = (u: OpenAIUsage): number => {
  const n = u.prompt_tokens_details?.cached_tokens
  return typeof n === 'number' && Number.isFinite(n) && n > 0 ? Math.min(n, u.prompt_tokens ?? 0) : 0
}

interface OpenAIChunk {
  choices?: { delta?: { content?: string | null }; finish_reason?: string | null }[]
  usage?: OpenAIUsage | null
  error?: { message?: string }
}
