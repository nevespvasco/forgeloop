import { useState } from 'react'
import { parseRatings, toggleRating, type Rating } from '@/lib/ratings'
import { prefKey } from '@/lib/storageKeys'
import { IconButton } from './Button'

const KEY = prefKey('stepRatings')

function load(): Record<string, Rating> {
  try {
    return parseRatings(window.localStorage.getItem(KEY))
  } catch {
    return {}
  }
}

/**
 * A thumbs up or down for one step's answer. It is a note to yourself, kept on this machine only: it is never sent
 * anywhere and never changes a run. Pressing the same thumb again clears it.
 */
export function RatingButtons({ id }: { id: string }) {
  const [ratings, setRatings] = useState(load)
  const current = ratings[id]
  const set = (rating: Rating): void => {
    const next = toggleRating(ratings, id, rating)
    setRatings(next)
    try {
      window.localStorage.setItem(KEY, JSON.stringify(next))
    } catch {
      // Storage can be unavailable; the rating then lasts until the view closes.
    }
  }
  return (
    <span className="rating" role="group" aria-label="Rate this answer">
      <IconButton icon="thumbUp" label="Good answer" size="sm" active={current === 'up'} onClick={() => set('up')} />
      <IconButton icon="thumbDown" label="Poor answer" size="sm" active={current === 'down'} onClick={() => set('down')} />
    </span>
  )
}
