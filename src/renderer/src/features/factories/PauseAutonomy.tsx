import { useEffect, useState } from 'react'
import { api } from '@/api'
import { Switch } from '@/components/Fields'
import { errorMessage } from '@/lib/errors'
import { toast } from '@/state/toasts'

/** The kill switch (ADR-0052): while it is on, no policy answers anything by itself. It resets when the app restarts. */
export function PauseAutonomy() {
  const [paused, setPaused] = useState<boolean>()
  useEffect(() => {
    let current = true
    api.autonomy.paused().then(
      (value) => current && setPaused(value),
      () => current && setPaused(false)
    )
    return () => {
      current = false
    }
  }, [])
  const change = async (next: boolean): Promise<void> => {
    try {
      await api.autonomy.setPaused(next)
      setPaused(next)
    } catch (error) {
      toast.error('Could not change the switch', errorMessage(error))
    }
  }
  return (
    <Switch
      checked={paused === true}
      disabled={paused === undefined}
      onChange={(on) => void change(on)}
      label="Pause autonomy"
      description="While on, every question goes to you (or is refused when nobody is there), in every run, until you turn it off or restart the app."
    />
  )
}
