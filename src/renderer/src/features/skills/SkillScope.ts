import { createContext, useContext } from 'react'

/** What a step's skill picker needs to know about its factory, without threading props through the step tree. */
export interface SkillScope {
  projectPath?: string
  /** The factory's default skills (what a step uses when it does not choose its own). */
  factorySkills: string[]
  allowUserSkills: boolean
}

export const SkillScopeContext = createContext<SkillScope>({ factorySkills: [], allowUserSkills: false })
export const useSkillScope = (): SkillScope => useContext(SkillScopeContext)
