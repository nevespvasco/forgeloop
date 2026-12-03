import { AppError } from '../errors'

/** Hands a key to one holder at a time, in arrival order. Waiting honours cancellation. */
export class KeyedMutex {
  private readonly tails = new Map<string, Promise<void>>()

  /** Resolves with the unlock function once every earlier holder of `key` has unlocked. */
  async lock(key: string, signal: AbortSignal): Promise<() => void> {
    if (signal.aborted) throw new AppError('Cancelled', 'cancelled')
    const previous = this.tails.get(key) ?? Promise.resolve()
    let unlock!: () => void
    const mine = new Promise<void>((resolve) => (unlock = resolve))
    const tail = previous.then(() => mine)
    this.tails.set(key, tail)
    void tail.then(() => {
      if (this.tails.get(key) === tail) this.tails.delete(key)
    })

    let onAbort!: () => void
    const cancelled = new Promise<never>((_, reject) => {
      onAbort = () => reject(new AppError('Cancelled', 'cancelled'))
      signal.addEventListener('abort', onAbort, { once: true })
    })
    try {
      await Promise.race([previous, cancelled])
    } catch (error) {
      unlock() // we never held it: let the next waiter through once the previous holder is done
      throw error
    } finally {
      signal.removeEventListener('abort', onAbort)
    }
    let released = false
    return () => {
      if (released) return
      released = true
      unlock()
    }
  }
}
