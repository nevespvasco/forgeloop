import { createContext, useContext } from 'react'

/**
 * Whether the factory being edited may use "For each item" steps, and the app's caps (ADR-0072). Provided around the
 * steps editor and the flow view; without a provider it reads as switched off, the default.
 */
export interface ForEachAvailability {
  enabled: boolean
  maxItems: number
  maxConcurrency: number
}

export const ForEachContext = createContext<ForEachAvailability>({ enabled: false, maxItems: 20, maxConcurrency: 3 })

export const useForEach = (): ForEachAvailability => useContext(ForEachContext)

/** Where to turn it on, said the same way everywhere it is off. */
export const FOR_EACH_OFF_HINT = 'Turned off. Turn it on in this factory’s settings (Safety and budget) or for every factory in Settings → General.'
