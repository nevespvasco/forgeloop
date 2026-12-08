import { isLoopbackHttpUrl } from '@shared/domain-helpers'
import { AppError } from '../errors'
import type { StartedProcess } from '../exec'

/** Where a Run the app step looks for a dev server: only this computer, only http(s). Refuses anything else before a request is made. */
export function requireLoopbackUrl(url: string): string {
  if (!isLoopbackHttpUrl(url)) throw new AppError('The address must be http:// or https:// on this computer (localhost or 127.0.0.1).', 'invalid')
  return new URL(url.trim()).toString()
}

export interface ReadyOptions {
  timeoutMs: number
  signal: AbortSignal
  /** The server's process, when this call started it: a server that exits before it answers fails at once, with its output. */
  process?: StartedProcess
  /** Pause between tries; tests shorten it. */
  intervalMs?: number
}

/** One request to the dev server. Any HTTP answer counts, even an error page: it means something is listening. */
async function answers(url: string, signal: AbortSignal): Promise<boolean> {
  try {
    const response = await fetch(url, { method: 'GET', redirect: 'manual', signal: AbortSignal.any([signal, AbortSignal.timeout(2000)]) })
    await response.body?.cancel().catch(() => undefined)
    return true
  } catch {
    return false
  }
}

/** True when something already answers at `url` (used to find a server that is already up before starting another). */
export async function isAnswering(url: string, signal: AbortSignal): Promise<boolean> {
  return answers(requireLoopbackUrl(url), signal)
}

/** Waits until `url` answers. Throws when the time runs out, the process exits first, or the signal aborts. */
export async function waitForReady(rawUrl: string, options: ReadyOptions): Promise<void> {
  const url = requireLoopbackUrl(rawUrl)
  const deadline = Date.now() + options.timeoutMs
  const interval = options.intervalMs ?? 300
  for (;;) {
    if (options.signal.aborted) throw new AppError('Cancelled', 'cancelled')
    if (options.process && !options.process.running) {
      const result = await options.process.exited
      const tail = options.process.output().trim().split('\n').slice(-8).join('\n')
      throw new AppError(
        `The dev server stopped before it answered${result.error ? `: ${result.error}` : result.code === null ? '' : ` (exit code ${result.code})`}.${tail ? `\n${tail}` : ''}`,
        'config'
      )
    }
    if (await answers(url, options.signal)) return
    if (Date.now() + interval > deadline) {
      const tail = options.process?.output().trim().split('\n').slice(-8).join('\n')
      throw new AppError(`Nothing answered at ${url} within ${Math.round(options.timeoutMs / 1000)} seconds. Check the command and the address.${tail ? `\n${tail}` : ''}`, 'timeout')
    }
    await new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer)
        options.signal.removeEventListener('abort', done)
        resolve()
      }
      const timer = setTimeout(done, interval)
      options.signal.addEventListener('abort', done, { once: true })
    })
  }
}
