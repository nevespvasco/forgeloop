import { createContext } from 'react'
import type { StepEditTarget } from '@shared/api'

/** Opens "write steps with AI" aimed at a place in the flow. Provided by the Steps tab; a step's menu uses it for its own position. */
export const StepAiContext = createContext<((target: StepEditTarget) => void) | null>(null)
