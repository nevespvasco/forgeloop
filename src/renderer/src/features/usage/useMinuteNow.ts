import { useEffect, useState } from 'react'

/** The time, read twice a minute: enough for "resets in 12m" without drawing a page again every second. */
export function useMinuteNow(): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000)
    return () => clearInterval(timer)
  }, [])
  return now
}
