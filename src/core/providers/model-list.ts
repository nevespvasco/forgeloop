import { AppError } from '../errors'
import { httpError, networkError } from './http'

/** Most model ids kept from one endpoint; a hostile or huge listing must not flood the UI. */
export const MAX_LISTED_MODELS = 500
const MAX_MODEL_ID_LENGTH = 200
const MAX_BODY_CHARS = 2_000_000

// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/

/** Model ids come from the network, so they are untrusted: strings only, bounded, printable, unique. */
export function sanitizeModelIds(ids: readonly unknown[]): string[] {
  const seen = new Set<string>()
  for (const raw of ids) {
    if (typeof raw !== 'string') continue
    const id = raw.trim()
    if (!id || id.length > MAX_MODEL_ID_LENGTH || CONTROL_CHARS.test(id)) continue
    seen.add(id)
    if (seen.size >= MAX_LISTED_MODELS) break
  }
  return [...seen]
}

/**
 * GET a models listing and return the ids found under `data[].id` (the shape the OpenAI-style servers and
 * the Anthropic API share). Errors are mapped like the generate calls, so a key never reaches a message.
 */
export async function fetchModelIds(
  fetchImpl: typeof fetch,
  url: string,
  headers: Record<string, string>,
  provider: string,
  signal: AbortSignal
): Promise<string[]> {
  let response: Response
  try {
    response = await fetchImpl(url, { method: 'GET', headers, signal })
  } catch (error) {
    throw networkError(error, provider)
  }
  if (!response.ok) throw await httpError(response, provider)
  let payload: unknown
  try {
    const text = await response.text()
    payload = JSON.parse(text.slice(0, MAX_BODY_CHARS))
  } catch {
    throw new AppError(`${provider} returned a model list that could not be read.`, 'bad-request')
  }
  const data = (payload as { data?: unknown } | null)?.data
  if (!Array.isArray(data)) throw new AppError(`${provider} did not return a model list.`, 'bad-request')
  return sanitizeModelIds(data.map((entry) => (entry as { id?: unknown } | null)?.id))
}
