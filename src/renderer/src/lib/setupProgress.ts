import type { DoctorCheck } from '@shared/domain'

/** How much of setup is in order: checks that pass out of all of them. `complete` once nothing fails or warns. */
export function setupProgress(checks: readonly Pick<DoctorCheck, 'status'>[]): { done: number; total: number; complete: boolean } {
  const ok = checks.filter((c) => c.status === 'ok').length
  const bad = checks.filter((c) => c.status === 'fail' || c.status === 'warn').length
  return { done: ok, total: checks.length, complete: checks.length > 0 && bad === 0 }
}
