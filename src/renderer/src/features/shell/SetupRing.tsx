import { useEffect } from 'react'
import { Tooltip } from '@/components/Tooltip'
import { setupProgress } from '@/lib/setupProgress'
import { useDoctor } from '@/state/doctor'

const R = 7
const C = 2 * Math.PI * R

/** A small ring on the Settings link while setup is unfinished: how many checks pass. Gone once everything is in order. */
export function SetupRing() {
  const checks = useDoctor((s) => s.checks)
  const state = useDoctor((s) => s.state)
  useEffect(() => {
    if (useDoctor.getState().state === 'idle') void useDoctor.getState().load()
  }, [])
  if (state !== 'ready' && checks.length === 0) return null
  const { done, total, complete } = setupProgress(checks)
  if (complete || total === 0) return null
  const label = `Setup: ${done} of ${total} checks pass`
  return (
    <Tooltip label={label} side="right">
      <span className="setup-ring" role="img" aria-label={label}>
        <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
          <circle cx="9" cy="9" r={R} className="setup-ring__track" />
          <circle cx="9" cy="9" r={R} className="setup-ring__fill" strokeDasharray={C} strokeDashoffset={C * (1 - done / total)} />
        </svg>
      </span>
    </Tooltip>
  )
}
