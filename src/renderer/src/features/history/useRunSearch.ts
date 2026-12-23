import { useCallback, useEffect, useState } from 'react'
import type { RunSearchHit } from '@shared/domain'
import { api } from '@/api'
import { errorMessage } from '@/lib/errors'
import { useDebounced } from '@/lib/hooks'
import { isSearchQuery } from '@/lib/highlight'

export type SearchState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'ready'; hits: RunSearchHit[] }
  | { status: 'error'; message: string }

const DEBOUNCE_MS = 250
/** Hits asked for at once. The page filters them afterwards, so it asks for many. */
export const SEARCH_LIMIT = 200

/**
 * Full-text search over run inputs, prompts and outputs. Starts at two characters, waits for the user to
 * pause typing, and ignores any response that is no longer for the current query.
 */
export function useRunSearch(query: string): { state: SearchState; active: boolean; term: string; retry(): void } {
  const debounced = useDebounced(query.trim(), DEBOUNCE_MS)
  const [state, setState] = useState<SearchState>({ status: 'idle' })
  const [nonce, setNonce] = useState(0)
  const active = isSearchQuery(query)

  useEffect(() => {
    if (!isSearchQuery(debounced)) {
      setState({ status: 'idle' })
      return
    }
    let stale = false
    setState({ status: 'loading' })
    api.runs.search(debounced, SEARCH_LIMIT).then(
      (hits) => {
        if (!stale) setState({ status: 'ready', hits })
      },
      (error: unknown) => {
        if (!stale) setState({ status: 'error', message: errorMessage(error) })
      }
    )
    return () => {
      stale = true
    }
  }, [debounced, nonce])

  // While the user is still typing, keep showing "loading" rather than the previous query's hits.
  const pending = active && debounced !== query.trim()
  return { state: pending ? { status: 'loading' } : state, active, term: debounced, retry: useCallback(() => setNonce((n) => n + 1), []) }
}
