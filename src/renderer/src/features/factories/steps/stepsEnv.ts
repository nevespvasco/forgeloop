import { createContext, useContext } from 'react'

/** What a step's editor needs to know about its factory, without threading props through nested lists. */
export interface StepsEnv {
  /** The factory runs commands without asking. */
  trusted: boolean
  /** One model for every step: a step's level is not used. */
  singleModel: boolean
  /** `Provider · model` by step id: what a run would use now. */
  models: ReadonlyMap<string, string>
}

export const StepsEnvContext = createContext<StepsEnv>({ trusted: false, singleModel: false, models: new Map() })
export const useStepsEnv = (): StepsEnv => useContext(StepsEnvContext)
