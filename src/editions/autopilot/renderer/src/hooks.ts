import { useCallback, useEffect, useRef, useState } from 'react'
import type { WorkBoard } from '@autopilot/shared/api'
import { api } from './api'

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : 'Something went wrong.'
}

export interface Loadable<T> {
  data: T | undefined
  error: string | undefined
  loading: boolean
  reload(): Promise<void>
}

/** One request, shown with its loading and error states, and asked again on demand. */
export function useLoad<T>(load: () => Promise<T>, deps: readonly unknown[] = []): Loadable<T> {
  const [data, setData] = useState<T | undefined>()
  const [error, setError] = useState<string | undefined>()
  const [loading, setLoading] = useState(true)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const run = useCallback(load, deps)
  // Answers can arrive in another order than they were asked for: an older one never replaces a newer one.
  const asked = useRef(0)
  const shown = useRef(0)
  const reload = useCallback(async () => {
    const mine = ++asked.current
    const settle = (apply: () => void): void => {
      if (mine < shown.current) return
      shown.current = mine
      apply()
      setLoading(false)
    }
    try {
      const next = await run()
      settle(() => {
        setData(next)
        setError(undefined)
      })
    } catch (e) {
      settle(() => setError(errorText(e)))
    }
  }, [run])
  useEffect(() => {
    void reload()
  }, [reload])
  return { data, error, loading, reload }
}

/** The board, asked again whenever the app says it changed and every half minute (a window reset is time, not an event). */
export function useBoard(): Loadable<WorkBoard> {
  const board = useLoad(() => api.work.board())
  const { reload } = board
  useEffect(() => api.onWorkChanged(() => void reload()), [reload])
  useEffect(() => {
    const timer = setInterval(() => void reload(), 30_000)
    return () => clearInterval(timer)
  }, [reload])
  return board
}
