import { createContext, useContext } from 'react'

/**
 * Whether the factory being edited may use "For each item" steps, and the app's caps (ADR-0072). Provided around the
 * steps editor and the flow view; without a provider it reads as switched off, the default.
 */
export interface ForEachAvailability {
  enabled: boolean
  maxItems: number
  maxConcurrency: number
  /** Opens where it is switched on for this factory. Absent for a template, which has no settings of its own. */
  openSettings?: () => void
}

export const ForEachContext = createContext<ForEachAvailability>({ enabled: false, maxItems: 20, maxConcurrency: 3 })

export const useForEach = (): ForEachAvailability => useContext(ForEachContext)

/** Where to turn it on, said the same way everywhere it is off. */
export const FOR_EACH_OFF_HINT = 'Turned off. Turn it on in this factory’s Settings tab, or for every factory in Settings → General.'
