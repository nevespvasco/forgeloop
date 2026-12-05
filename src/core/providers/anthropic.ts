import type { ProviderConfig } from '@shared/domain'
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
    const base = (this.config.baseUrl || DEFAULT_BASE_URL).replace(/\/+$/, '')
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

    const base = (this.config.baseUrl || DEFAULT_BASE_URL).replace(/\/+$/, '')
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
          max_tokens: DEFAULT_MAX_TOKENS,
          stream: true,
          ...(request.system ? { system: request.system } : {}),
          messages: [{ role: 'user', content: request.prompt }]
        })
      })
    } catch (error) {
      throw networkError(error, this.name)
    }
    if (!response.ok) throw await httpError(response, this.name)
    if (!response.body) throw new AppError(`${this.name} returned an empty response.`, 'network')

    for await (const message of parseSse(response.body)) {
      let payload: AnthropicEvent
      try {
        payload = JSON.parse(message.data) as AnthropicEvent
      } catch {
        continue
      }
      switch (payload.type) {
        case 'message_start':
          if (payload.message?.usage) yield { type: 'usage', usage: { inputTokens: payload.message.usage.input_tokens ?? 0 } }
          break
        case 'content_block_delta':
          if (payload.delta?.type === 'text_delta' && payload.delta.text) yield { type: 'text', text: payload.delta.text }
          break
        case 'message_delta':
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
  }
}

interface AnthropicEvent {
  type: string
  message?: { usage?: { input_tokens?: number } }
  delta?: { type?: string; text?: string }
  usage?: { output_tokens?: number }
  error?: { type?: string; message?: string }
}
