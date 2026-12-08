import type { FailureKind } from '@shared/ci'

/**
 * Reading a red build with TypeSafe (ADR-0068). Two yes/no questions about the scrubbed failure report: would a plain re-run
 * probably fix it, and is it infrastructure rather than the code? The answers are numbers compared with a threshold here;
 * nothing the service sends is ever text for a prompt or a command. The result only ever suggests.
 */
export interface CiAssist {
  available(): Promise<boolean>
  noulMany(input: { state: unknown; questions: Record<string, string>; signal?: AbortSignal }): Promise<Record<string, number>>
}

/** Both questions must be at least this sure before a failure is called anything but a code problem. */
export const CLASSIFY_ABOVE = 0.8

const QUESTIONS = {
  flaky: 'Does this failure look flaky or intermittent, such that running the same checks again would probably make them pass?',
  infra: 'Is this failure caused by the CI infrastructure (network, runner, package registry, timeout, rate limit, disk) rather than by the code change?'
}

export interface FailureClassification {
  kind: FailureKind
  probability: number
}

/** `undefined` when TypeSafe is not available for CI or could not answer: the caller then does what it always did. */
export async function classifyCiFailure(assist: CiAssist, report: string, signal?: AbortSignal): Promise<FailureClassification | undefined> {
  if (!(await assist.available())) return undefined
  const answers = await assist.noulMany({ state: { failure_report: report }, questions: QUESTIONS, signal })
  const flaky = answers.flaky
  const infra = answers.infra
  if (flaky === undefined && infra === undefined) return undefined
  const best = (flaky ?? 0) >= (infra ?? 0) ? { kind: 'flaky' as const, probability: flaky ?? 0 } : { kind: 'infra' as const, probability: infra ?? 0 }
  if (best.probability >= CLASSIFY_ABOVE) return best
  return { kind: 'code', probability: 1 - Math.max(flaky ?? 0, infra ?? 0) }
}

export const failureSuggestion = (c: FailureClassification): string =>
  `TypeSafe thinks this is ${c.kind === 'flaky' ? 'a flaky check' : 'an infrastructure problem'} (${Math.round(c.probability * 100)}% sure), not a code problem. Re-run the checks first, or press “Fix now” to try a fix anyway.`
