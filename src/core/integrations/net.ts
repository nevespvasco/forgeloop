import { trimTrailingSlashes } from '@shared/paths'
import { AppError } from '../errors'

/**
 * The only door to GitHub, Notion, Linear, Slack and TypeSafe. Everything that talks to those services goes through `ApiHttp`, which
 *  - only ever contacts the one host the user configured (the URL is validated; redirects to another origin are refused,
 *    so the bearer token can never be forwarded elsewhere),
 *  - has a timeout and a response size cap,
 *  - maps failures to messages a person can act on, with the token scrubbed out.
 */

const LOOPBACK = /^(localhost|127\.0\.0\.1|\[::1\]|.+\.localhost)$/i
const MAX_REDIRECTS = 3

/** Validate a user-supplied API root and return it without a trailing slash. https only; http is accepted for loopback (tests, local mocks). */
export function validateApiUrl(raw: string, label: string): string {
  let url: URL
  try {
    url = new URL(raw.trim())
  } catch {
    throw new AppError(`${label}: "${raw.trim().slice(0, 80)}" is not a valid URL.`, 'invalid')
  }
  const loopback = LOOPBACK.test(url.hostname)
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback))
    throw new AppError(`${label} must start with https:// (plain http is only allowed for localhost).`, 'invalid')
  if (url.username || url.password) throw new AppError(`${label} must not contain a user name or password.`, 'invalid')
  if (url.search || url.hash) throw new AppError(`${label} must not contain a query string or fragment.`, 'invalid')
  return `${url.origin}${trimTrailingSlashes(url.pathname)}`
}

export interface HttpRequest {
  method?: 'GET' | 'POST' | 'PATCH' | 'PUT'
  /** Path (and query) below the API root; must start with `/`. */
  path: string
  headers?: Record<string, string>
  json?: unknown
  /** Cap for the response body in bytes (default 2 MiB). */
  maxBytes?: number
  /**
   * `false`: a redirect is returned to the caller as an ordinary response (status 3xx, `location` header) and is not
   * followed. Used for job logs, which GitHub serves from another host: the caller fetches that host through its own
   * credential-free `ApiHttp`, so the token still never leaves the configured origin.
   */
  followRedirects?: boolean
}

export interface HttpResponse {
  status: number
  ok: boolean
  headers: Headers
  text: string
  /** The body was longer than `maxBytes` and was cut. */
  truncated: boolean
}

export interface ApiHttpOptions {
  base: string
  service: 'GitHub' | 'Notion' | 'TypeSafe' | 'Linear' | 'Slack' | 'SonarQube'
  /** Authorization and friends, resolved per request so a rotated token is picked up. */
  headers(): Promise<Record<string, string>>
  /** Strings (the token) that must never appear in an error message. */
  secrets?: () => string[]
  fetch?: typeof fetch
  timeoutMs?: number
  /** Cancels the request from outside (the run was stopped). A cancelled request is reported as `cancelled`, not as a timeout. */
  signal?: AbortSignal
}

async function readLimited(response: Response, maxBytes: number): Promise<{ text: string; truncated: boolean }> {
  if (!response.body) return { text: '', truncated: false }
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  let truncated = false
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > maxBytes) {
      chunks.push(value.subarray(0, value.byteLength - (size - maxBytes)))
      truncated = true
      await reader.cancel().catch(() => undefined)
      break
    }
    chunks.push(value)
  }
  const text = Buffer.concat(chunks).toString('utf8')
  // The cut may split a multi-byte character.
  return { text: truncated ? text.replace(/�$/, '') : text, truncated }
}

export class ApiHttp {
  private readonly origin: string

  constructor(private readonly options: ApiHttpOptions) {
    this.origin = new URL(options.base).origin
  }

  private signal(): AbortSignal {
    const timeout = AbortSignal.timeout(this.options.timeoutMs ?? 20_000)
    return this.options.signal ? AbortSignal.any([timeout, this.options.signal]) : timeout
  }

  private scrub(text: string): string {
    let out = text
    for (const secret of this.options.secrets?.() ?? []) if (secret.length >= 8) out = out.split(secret).join('***')
    return out
  }

  /** Performs the request. Resolves for any HTTP status; rejects only when the service cannot be reached. */
  async send(request: HttpRequest): Promise<HttpResponse> {
    if (!request.path.startsWith('/')) throw new AppError('Internal error: request path must start with "/".', 'unknown')
    const doFetch = this.options.fetch ?? fetch
    const auth = await this.options.headers()
    const method = request.method ?? 'GET'
    let url = new URL(this.options.base + request.path)
    if (url.origin !== this.origin) throw new AppError(`Refusing to contact ${url.origin}.`, 'invalid')

    for (let hop = 0; ; hop++) {
      let response: Response
      try {
        response = await doFetch(url, {
          method,
          headers: {
            'User-Agent': 'forgeloop',
            ...(request.json !== undefined ? { 'Content-Type': 'application/json' } : {}),
            ...auth,
            ...request.headers
          },
          ...(request.json !== undefined ? { body: JSON.stringify(request.json) } : {}),
          redirect: 'manual',
          signal: this.signal()
        })
      } catch (error) {
        if (this.options.signal?.aborted) throw new AppError(`The request to ${this.options.service} was cancelled.`, 'cancelled')
        const timedOut = error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')
        const reason = timedOut ? `it did not answer within ${Math.round((this.options.timeoutMs ?? 20_000) / 1000)} seconds` : this.scrub(describeNetworkError(error))
        throw new AppError(`Could not reach ${this.options.service} at ${url.host}: ${reason}.`, timedOut ? 'timeout' : 'network', { retryable: true })
      }

      if (request.followRedirects !== false && [301, 302, 307, 308].includes(response.status)) {
        const location = response.headers.get('location')
        await response.body?.cancel().catch(() => undefined)
        const next = location ? new URL(location, url) : null
        if (!next || next.origin !== this.origin)
          throw new AppError(`${this.options.service} redirected the request to another host, which Forgeloop refuses.`, 'invalid')
        if (method !== 'GET' || hop >= MAX_REDIRECTS) throw new AppError(`${this.options.service} redirected the request; it was not followed.`, 'invalid')
        url = next
        continue
      }

      let body: { text: string; truncated: boolean }
      try {
        body = await readLimited(response, request.maxBytes ?? 2 * 1024 * 1024)
      } catch (error) {
        // The timeout also covers a server that sends headers and then stalls mid-body.
        const timedOut = error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')
        throw new AppError(
          `Could not read ${this.options.service}'s answer from ${url.host}: ${timedOut ? 'it stopped answering' : this.scrub(describeNetworkError(error))}.`,
          timedOut ? 'timeout' : 'network',
          { retryable: true }
        )
      }
      return { status: response.status, ok: response.ok, headers: response.headers, text: body.text, truncated: body.truncated }
    }
  }

  /** Like `send` but throws a readable error for any non-2xx answer. */
  async ok(request: HttpRequest): Promise<HttpResponse> {
    const response = await this.send(request)
    if (!response.ok) throw this.failure(response)
    return response
  }

  async json(request: HttpRequest): Promise<unknown> {
    const response = await this.ok(request)
    if (response.truncated) throw new AppError(`${this.options.service} sent a response that is too large to read.`, 'invalid')
    try {
      return response.text ? JSON.parse(response.text) : {}
    } catch {
      throw new AppError(`${this.options.service} answered with something that is not JSON. Check the API URL in Settings → Integrations.`, 'bad-request')
    }
  }

  failure(response: HttpResponse): AppError {
    const service = this.options.service
    let detail = ''
    try {
      const parsed = JSON.parse(response.text) as { message?: unknown; detail?: unknown }
      // GitHub and Notion send `message`; TypeSafe sends `detail` (a string, or a list of validation problems we do not echo).
      detail = typeof parsed.message === 'string' ? parsed.message : typeof parsed.detail === 'string' ? parsed.detail : ''
    } catch {
      detail = response.text.slice(0, 200)
    }
    detail = this.scrub(detail).replace(/\s+/g, ' ').slice(0, 300).trim()
    const suffix = detail ? `: ${detail}` : ''
    const { status, headers } = response

    if (service === 'TypeSafe') {
      if (status === 401 || status === 403) return new AppError(`TypeSafe rejected the API key (HTTP ${status})${suffix}. Replace it in Settings → Integrations.`, 'auth')
      if (status === 429) return new AppError(`TypeSafe rate limit reached${suffix}. Try again in a few minutes.`, 'rate-limit', { retryable: true })
      if (status === 529 || status >= 500) return new AppError(`TypeSafe is unavailable (HTTP ${status})${suffix}`, 'overloaded', { retryable: true })
      return new AppError(`TypeSafe did not accept the request (HTTP ${status})${suffix}`, 'bad-request')
    }
    if (service === 'Slack') {
      // Slack answers with a short code in plain text (`invalid_payload`, `no_service`, ...); it is shown as it is, capped.
      if (status === 400) return new AppError(`Slack did not accept the message${suffix}.`, 'bad-request')
      if (status === 403 || status === 404 || status === 410)
        return new AppError(`Slack no longer accepts this webhook (HTTP ${status})${suffix}. Create a new incoming webhook and save it in Settings → Integrations.`, 'auth')
      if (status === 429) return new AppError(`Slack rate limit reached${suffix}. Try again in a minute.`, 'rate-limit', { retryable: true })
      if (status >= 500) return new AppError(`Slack is unavailable (HTTP ${status})${suffix}`, 'overloaded', { retryable: true })
      return new AppError(`Slack request failed (HTTP ${status})${suffix}`, 'bad-request')
    }
    if (service === 'Linear') {
      // Linear reports most problems as HTTP 200 with an `errors` list, which the client turns into an error itself.
      if (status === 400 || status === 401 || status === 403)
        return new AppError(`Linear rejected the API key (HTTP ${status})${suffix}. Replace it in Settings → Integrations.`, 'auth')
      if (status === 429) return new AppError(`Linear rate limit reached${suffix}. Try again in a few minutes.`, 'rate-limit', { retryable: true })
      if (status >= 500) return new AppError(`Linear is unavailable (HTTP ${status})${suffix}`, 'overloaded', { retryable: true })
      return new AppError(`Linear request failed (HTTP ${status})${suffix}`, 'bad-request')
    }
    if (status === 401) return new AppError(`${service} rejected the token (HTTP 401)${suffix}. Replace it in Settings → Integrations.`, 'auth')
    if (status === 403 || status === 429) {
      if (headers.get('x-ratelimit-remaining') === '0' || /rate limit/i.test(detail) || status === 429)
        return new AppError(`${service} rate limit reached${suffix}. Try again in a few minutes.`, 'rate-limit', { retryable: true })
      if (headers.get('x-github-sso'))
        return new AppError('This organisation requires SAML single sign-on. Open github.com → Settings → Developer settings → your token → "Configure SSO" and authorise it.', 'auth')
      return new AppError(`${service} refused the request (HTTP 403)${suffix}. The token probably lacks permission for this item or action.`, 'auth')
    }
    if (status === 404)
      return new AppError(
        service === 'GitHub'
          ? `GitHub answered "not found"${suffix}. Either it does not exist, or the token cannot see it (private repositories answer 404).`
          : `Notion cannot find that${suffix}. Share the page or database with your integration (••• → Connections).`,
        'not-found'
      )
    if (status === 409 || status === 422 || status === 400) return new AppError(`${service} did not accept the request (HTTP ${status})${suffix}`, 'bad-request')
    if (status >= 500) return new AppError(`${service} is unavailable (HTTP ${status})${suffix}`, 'overloaded', { retryable: true })
    return new AppError(`${service} request failed (HTTP ${status})${suffix}`, 'bad-request')
  }
}

function describeNetworkError(error: unknown): string {
  if (!(error instanceof Error)) return 'unknown error'
  const cause = error.cause instanceof Error ? ` (${error.cause.message})` : ''
  return `${error.message}${cause}`
}
