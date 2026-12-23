import { INTEGRATION_CHECK_ID } from '../lib/integrations'
import type { DoctorCheck } from '@shared/domain'

export interface CheckSection {
  id: 'providers' | 'integrations' | 'computer'
  title: string
  checks: DoctorCheck[]
}

const SECTION_OF = (check: DoctorCheck): CheckSection['id'] =>
  check.id === 'providers' || check.id === 'default-provider' || check.id.startsWith('cli:') ? 'providers' : INTEGRATION_CHECK_ID.test(check.id) ? 'integrations' : 'computer'

const TITLE: Record<CheckSection['id'], string> = { providers: 'AI providers', integrations: 'Integrations', computer: 'This computer' }

/** The checks of `app.doctor()` grouped the way the setup guide shows them, in a fixed order; an empty group is left out. */
export function groupChecks(checks: readonly DoctorCheck[]): CheckSection[] {
  const sections: CheckSection[] = (['providers', 'integrations', 'computer'] as const).map((id) => ({ id, title: TITLE[id], checks: [] }))
  for (const check of checks) sections.find((s) => s.id === SECTION_OF(check))?.checks.push(check)
  return sections.filter((s) => s.checks.length > 0)
}
