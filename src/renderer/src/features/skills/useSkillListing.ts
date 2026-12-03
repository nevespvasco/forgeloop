import { useMemo } from 'react'
import type { SkillListing, SkillQuery } from '@shared/skills'
import { api } from '@/api'
import { useAsync } from '@/lib/hooks'

export interface SkillListingState {
  listing: SkillListing | undefined
  loading: boolean
  error: string | undefined
  reload(): void
}

/** The skills available to a project / factory. Reloads when the project or the per-factory opt-in changes. */
export function useSkillListing(query: SkillQuery): SkillListingState {
  const { projectPath, allowUserSkills } = query
  const { data, error, loading, reload } = useAsync(
    () => api.skills.list({ ...(projectPath ? { projectPath } : {}), ...(allowUserSkills ? { allowUserSkills } : {}) }),
    [projectPath, allowUserSkills]
  )
  return useMemo(() => ({ listing: data, loading, error, reload }), [data, loading, error, reload])
}
