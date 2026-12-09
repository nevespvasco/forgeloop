export type Rating = 'up' | 'down'

const MAX_RATINGS = 500

/** Reads a stored ratings map defensively: anything that is not `up` or `down` for a string key is dropped. */
export function parseRatings(raw: string | null): Record<string, Rating> {
  if (!raw) return {}
  try {
    const value: unknown = JSON.parse(raw)
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return {}
    const out: Record<string, Rating> = {}
    for (const [key, rating] of Object.entries(value)) if (rating === 'up' || rating === 'down') out[key] = rating
    return out
  } catch {
    return {}
  }
}

/** Sets, flips or clears (same rating again) one rating, keeping at most `MAX_RATINGS` of the newest. */
export function toggleRating(ratings: Readonly<Record<string, Rating>>, key: string, rating: Rating): Record<string, Rating> {
  const { [key]: current, ...rest } = ratings
  if (current === rating) return rest
  const entries = Object.entries({ ...rest, [key]: rating })
  return Object.fromEntries(entries.slice(-MAX_RATINGS))
}
