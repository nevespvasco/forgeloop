import { useEffect, useState } from 'react'
import { api } from '@/api'
import { Button } from '@/components/Button'
import { Switch } from '@/components/Fields'
import { errorMessage } from '@/lib/errors'
import { toast } from '@/state/toasts'

/** The kill switch (ADR-0052): while it is on, no policy answers anything by itself. It resets when the app restarts. */
export function PauseAutonomy() {
  const [paused, setPaused] = useState<boolean>()
  // A failed read must not show the switch as off when autonomy may be paused: it says so, and turning it on still works.
  const [readError, setReadError] = useState<string>()
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    let current = true
    setReadError(undefined)
    api.autonomy.paused().then(
      (value) => current && setPaused(value),
      (error: unknown) => current && setReadError(errorMessage(error))
    )
    return () => {
      current = false
    }
  }, [attempt])
  const change = async (next: boolean): Promise<void> => {
    try {
      await api.autonomy.setPaused(next)
      setPaused(next)
      setReadError(undefined)
    } catch (error) {
      toast.error('Could not change the switch', errorMessage(error))
    }
  }
  return (
    <>
      <Switch
        checked={paused === true}
        disabled={paused === undefined && readError === undefined}
        onChange={(on) => void change(on)}
        label="Pause autonomy"
        description="While on, every question goes to you (or is refused when nobody is there), in every run, until you turn it off or restart the app."
      />
      {readError ? (
        <p className="field__error" role="alert">
          Could not read whether autonomy is paused ({readError}). Turning it on still pauses it.{' '}
          <Button variant="link" onClick={() => setAttempt((n) => n + 1)}>Retry</Button>
        </p>
      ) : null}
    </>
  )
}
