import { useCallback, useEffect, useState } from 'react'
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
  const reload = useCallback(async () => {
    try {
      setData(await run())
      setError(undefined)
    } catch (e) {
      setError(errorText(e))
    } finally {
      setLoading(false)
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
