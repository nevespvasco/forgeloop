import type { ChildProcess } from 'node:child_process'

/**
 * What a provider that runs a local tool as a child process needs to stay safe: the tool runs in its own process group (so
 * stopping it also stops whatever it started), it is stopped politely and then for good, and its time limit is a limit on silence: it counts
 * only the time the tool itself spends without showing any sign of life (`touch`), not the time a question waits for a person.
 */
export class ProcessGuard {
  /** The exit code, once the process has closed; `null` when it was killed by a signal. */
  readonly exit: Promise<number | null>
  timedOut = false
  private closed = false
  private left: number
  private armedAt = 0
  private timer: NodeJS.Timeout | undefined
  private stopped = false

  /** `limitMs <= 0` means no time limit. */
  constructor(
    private readonly child: ChildProcess,
    private readonly limitMs: number
  ) {
    this.left = limitMs
    this.exit = new Promise<number | null>((resolve) =>
      child.on('close', (code) => {
        this.closed = true
        resolve(code)
      })
    )
  }

  private signalGroup(signal: NodeJS.Signals): void {
    if (this.closed) return // never signal a pid that may have been recycled
    try {
      if (this.child.pid !== undefined) process.kill(-this.child.pid, signal)
    } catch {
      /* group already gone */
    }
  }

  /** SIGTERM now, SIGKILL two seconds later. Safe to call again and after the process has ended. */
  killTree = (): void => {
    this.signalGroup('SIGTERM')
    setTimeout(() => this.signalGroup('SIGKILL'), 2000).unref()
  }

  /** Starts (or restarts, after `disarm`) the clock with the time that is left. */
  arm = (): void => {
    if (this.limitMs <= 0 || this.stopped) return
    this.armedAt = Date.now()
    this.timer = setTimeout(() => {
      this.timedOut = true
      this.killTree()
    }, Math.max(this.left, 1))
  }

  /** The process showed it is alive (it wrote something): the whole limit is available again. Does nothing while the clock is not running. */
  touch = (): void => {
    if (!this.timer) return
    this.disarm()
    this.left = this.limitMs
    this.arm()
  }

  /** Stops the clock and remembers how much time was used. */
  disarm = (): void => {
    if (!this.timer) return
    clearTimeout(this.timer)
    this.timer = undefined
    this.left -= Date.now() - this.armedAt
  }

  /** A new call on a process that stays alive: the whole limit is available again. */
  reset(): void {
    this.disarm()
    this.left = this.limitMs
  }

  /** No more time limit, ever: called when the call is over. */
  stop(): void {
    this.stopped = true
    this.disarm()
  }

  get hasClosed(): boolean {
    return this.closed
  }
}
