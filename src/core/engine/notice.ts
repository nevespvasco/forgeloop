import type { RunContext } from './context'

/** How often the clock looks at the run. A notice is for a person, so half a minute late is fine; a quiet CLI step still gets one. */
export const NOTICE_TICK_MS = 20_000

const fmtTokens = (n: number): string => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(n))
const fmtMinutes = (ms: number): string => {
  const m = Math.floor(ms / 60_000)
  return m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`
}

/**
 * Notices, never stops: every `notifyEveryTokens` new tokens (cache reads left out) and every `notifyEveryMinutes` minutes a run has used, one `run.notice` event
 * says so, once per step of the threshold (a run that jumps two steps in one tick says it once). It is the wall clock that looks, so a
 * step that waits quietly on a model still gets its notice; nothing here can fail, cancel or pause the run.
 */
export function noticeCheck(c: RunContext, now: number, state: { tokens: number; time: number }): Promise<void> {
  const budget = c.policy?.budget
  const everyTokens = budget?.notifyEveryTokens ?? 0
  const everyMinutes = budget?.notifyEveryMinutes ?? 0
  // New tokens only: a prompt read again from the cache costs a tenth of a new one, and counting it made a long agent step look
  // many times more expensive than it was (a CLI step re-reads its whole conversation on every turn).
  const used = Math.max(0, c.run.usage.inputTokens - (c.run.usage.cacheReadTokens ?? 0)) + c.run.usage.outputTokens
  const elapsed = Math.max(0, now - c.run.startedAt)
  const turns = c.run.usage.turns
  const send = async (kind: 'tokens' | 'time', message: string): Promise<void> => {
    try {
      await c.fns.emit({ type: 'run.notice', kind, message, tokens: used, elapsedMs: elapsed, ...(turns ? { turns } : {}) })
    } catch {
      /* a notice that could not be written is not worth a run */
    }
  }
  const jobs: Promise<void>[] = []
  if (everyTokens > 0) {
    const step = Math.floor(used / everyTokens)
    if (step > state.tokens) {
      state.tokens = step
      jobs.push(send('tokens', `This task has used ${fmtTokens(used)} new tokens in ${fmtMinutes(elapsed)}. Nothing was stopped: write to it, pause it, or let it go on.`))
    }
  }
  if (everyMinutes > 0) {
    const step = Math.floor(elapsed / (everyMinutes * 60_000))
    if (step > state.time) {
      state.time = step
      jobs.push(send('time', `This task has been running for ${fmtMinutes(elapsed)} and used ${fmtTokens(used)} new tokens. Nothing was stopped: write to it, pause it, or let it go on.`))
    }
  }
  return Promise.all(jobs).then(() => undefined)
}

export function startNoticeWatch(c: RunContext, tickMs = NOTICE_TICK_MS): { stop: () => void } {
  const budget = c.policy?.budget
  if (!budget || ((budget.notifyEveryTokens ?? 0) <= 0 && (budget.notifyEveryMinutes ?? 0) <= 0)) return { stop: () => undefined }
  const state = { tokens: 0, time: 0 }
  let busy = false
  const timer = setInterval(() => {
    if (busy) return
    busy = true
    void noticeCheck(c, Date.now(), state).finally(() => {
      busy = false
    })
  }, tickMs)
  timer.unref?.()
  return { stop: () => clearInterval(timer) }
}
