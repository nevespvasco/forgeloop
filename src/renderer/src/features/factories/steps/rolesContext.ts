import { createContext, useContext } from 'react'
import type { Role } from '@shared/domain'

/** The factory's named roles (ADR-0146), for the role picker on a model step. */
export const RolesContext = createContext<readonly Role[]>([])
export const useRoles = (): readonly Role[] => useContext(RolesContext)
