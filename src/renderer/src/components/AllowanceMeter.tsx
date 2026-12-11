import { useEffect, useState } from 'react'
import type { ProviderAllowance } from '@shared/spend'
import { allowanceRows, observedText } from '@/lib/allowance'
import { Meter } from '@nevespvasco/dark-ui-kit'
import { ratioMeter } from '@/kit/meter'

/** Re-reads the clock now and then, so "resets in 12m" keeps counting down while the screen stays open. */
function useNow(everyMs = 30_000): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), everyMs)
    return () => clearInterval(timer)
  }, [everyMs])
  return now
}

/**
 * One provider's allowance (ADR-0069): a meter per window with how much is used and when it resets. A subscription's
 * windows come from the provider itself, so they only change when a run talks to it, and the note says how old they are.
 */
export function AllowanceMeter({ allowance, showName = false }: { allowance: ProviderAllowance; showName?: boolean }) {
  const now = useNow()
  const rows = allowanceRows(allowance, now)
  const age = observedText(allowance.observedAt, now)
  return (
    <div className="allowance" data-allowance-provider={allowance.providerId}>
      {showName ? <span className="allowance__name">{allowance.name}</span> : null}
      {rows.length === 0 ? (
        <span className="faint">
          {allowance.billing === 'subscription' ? 'No figures yet: they appear after the first run that uses this provider.' : 'No limits to show'}
        </span>
      ) : (
        <div className="budget">
          {rows.map((row) => (
            <div key={row.key} className={`budget__row budget--${row.level}`} title={row.source}>
              <span className="allowance__title">{row.title}</span>
              <Meter label={`${allowance.name}: ${row.title}`} {...ratioMeter(row.ratio)} />
              <span className="budget__label">{[row.used, row.reset].filter(Boolean).join(' · ')}</span>
              {row.level === 'over' ? <span className="budget__flag">Used up</span> : row.level === 'warn' ? <span className="budget__flag budget__flag--warn">Close to the limit</span> : null}
            </div>
          ))}
        </div>
      )}
      {age && rows.some((r) => r.source.startsWith('reported')) ? <span className="faint allowance__age">{age}</span> : null}
    </div>
  )
}
