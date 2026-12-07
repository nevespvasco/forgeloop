/** A push-to-pull queue: the connection pushes what the agent sends, the provider's generator pulls it. */
export class ChunkQueue<T> {
  private readonly items: T[] = []
  private waiting: { resolve: (v: IteratorResult<T>) => void; reject: (e: unknown) => void } | undefined
  private ended = false
  private failure: { error: unknown } | undefined

  push(item: T): void {
    if (this.ended) return
    if (this.waiting) {
      const w = this.waiting
      this.waiting = undefined
      w.resolve({ value: item, done: false })
    } else this.items.push(item)
  }

  end(): void {
    this.ended = true
    if (this.waiting && this.items.length === 0 && !this.failure) {
      const w = this.waiting
      this.waiting = undefined
      w.resolve({ value: undefined, done: true })
    }
  }

  fail(error: unknown): void {
    if (this.failure) return
    this.failure = { error }
    this.ended = true
    if (this.waiting) {
      const w = this.waiting
      this.waiting = undefined
      w.reject(error)
    }
  }

  next(): Promise<IteratorResult<T>> {
    const item = this.items.shift()
    if (item !== undefined) return Promise.resolve({ value: item, done: false })
    if (this.failure) return Promise.reject(this.failure.error)
    if (this.ended) return Promise.resolve({ value: undefined, done: true })
    return new Promise((resolve, reject) => {
      this.waiting = { resolve, reject }
    })
  }
}
