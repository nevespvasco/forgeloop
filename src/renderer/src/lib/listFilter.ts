/** Above this many items a list gets a filter box; below it a short list reads faster without one. */
export const LIST_FILTER_THRESHOLD = 6

/** Chips shown before the rest fold into “Show all N”. Every chip is shown: a row of chips wraps instead of hiding some. */
export const CHIP_LIMIT = Number.POSITIVE_INFINITY

const words = (query: string): string[] => query.trim().toLowerCase().split(/\s+/).filter(Boolean)

/**
 * Keeps the items whose text contains every word of the query (case ignored). Items whose text starts with the query come
 * first, the others keep their order. An empty query keeps everything as it is.
 */
export function filterByWords<T>(items: readonly T[], query: string, getText: (item: T) => string): T[] {
  const needles = words(query)
  if (needles.length === 0) return [...items]
  const whole = query.trim().toLowerCase()
  const starts: T[] = []
  const rest: T[] = []
  for (const item of items) {
    const text = getText(item).toLowerCase()
    if (!needles.every((w) => text.includes(w))) continue
    ;(text.startsWith(whole) ? starts : rest).push(item)
  }
  return [...starts, ...rest]
}

/** Selected items first, each group in its own order. */
export function pinSelectedFirst<T>(items: readonly T[], isSelected: (item: T) => boolean): T[] {
  const picked: T[] = []
  const others: T[] = []
  for (const item of items) (isSelected(item) ? picked : others).push(item)
  return [...picked, ...others]
}
