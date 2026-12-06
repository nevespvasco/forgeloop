import { createContext } from 'react'
import type { Step } from '@shared/domain'

/**
 * Gives a step that was just created the tier its factory's preset sets for its kind (ADR-0051). Provided around the
 * step list; outside it a new step is left as it is, which means "Auto".
 */
export const PresetTiersContext = createContext<(step: Step) => Step>((step) => step)
