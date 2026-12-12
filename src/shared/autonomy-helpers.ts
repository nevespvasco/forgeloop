/**
 * Autonomy presets and small helpers (ADR-0052). Zod-free, so the renderer can import values from here.
 * The policy's shape and its defaults live in `domain.ts`; these are complete values of that shape.
 */
import { DEFAULT_ASK_COMMANDS, type AutonomyPresetId } from './domain-helpers'
import type { AutonomyPolicy } from './domain'

/** Paths that wait for a person even when everything else runs by itself. */
export const DEFAULT_PROTECTED_PATHS: readonly string[] = ['.env*', '**/.env*', '.git/**', '**/*.pem', '**/*.key', '.npmrc', '.github/workflows/**']

/** What the app did before policies existed: ask, ask, ask. Also what an import always starts at. */
export function supervisedPolicy(): AutonomyPolicy {
  return {
    preset: 'supervised',
    permissions: { askFirst: [...DEFAULT_ASK_COMMANDS], unmatched: 'ask', network: 'ask', allowAlways: 'off' },
    files: { workspace: 'folder', writes: 'direct', protectedPaths: [] },
    terminals: { via: 'agent', envAllow: [], timeoutSec: 300, outputLimitBytes: 1_000_000 },
    gates: { steps: 'as-configured', checks: [], pullRequest: 'always', push: 'ask' },
    budget: { midStream: false, onExceed: 'fail' },
    unattended: { whenNobody: 'deny' },
    loops: {}
  }
}

/** Changes reach the project through a diff first; what is risky still asks; "always" lasts for the run. */
export function guardedPolicy(): AutonomyPolicy {
  return {
    ...supervisedPolicy(),
    preset: 'guarded',
    permissions: { askFirst: [...DEFAULT_ASK_COMMANDS], unmatched: 'ask', network: 'ask', allowAlways: 'run' },
    files: { workspace: 'folder', writes: 'overlay-gate', protectedPaths: [...DEFAULT_PROTECTED_PATHS] },
    terminals: { via: 'app', envAllow: [], timeoutSec: 300, outputLimitBytes: 1_000_000 },
    budget: { midStream: true, onExceed: 'fail' }
  }
}

/**
 * Runs on its own in an isolated worktree: changes apply there and the user merges the branch. Steps and the pull request
 * go ahead once the checks pass (none listed = they wait, so nothing is approved without evidence). The ask-first list,
 * protected paths and the budget stay on, and a question nobody can answer is refused, while what the policy allows still happens.
 */
export function autonomousPolicy(): AutonomyPolicy {
  return {
    ...supervisedPolicy(),
    preset: 'autonomous',
    permissions: { askFirst: [...DEFAULT_ASK_COMMANDS], unmatched: 'allow', network: 'allow', allowAlways: 'run' },
    files: { workspace: 'worktree', writes: 'overlay-auto', protectedPaths: [...DEFAULT_PROTECTED_PATHS] },
    terminals: { via: 'app', envAllow: [], timeoutSec: 600, outputLimitBytes: 1_000_000 },
    gates: { steps: 'auto-when-checks-pass', checks: [], pullRequest: 'auto-when-checks-pass', push: 'ask' },
    budget: { midStream: true, onExceed: 'fail' },
    unattended: { whenNobody: 'deny' }
  }
}

/**
 * What the assisted app allows (ADR-0109): a person follows the steps and approves them. Everything that approves, skips or
 * allows by itself is put back to asking; the user's own lists, paths, terminal and budget settings stay. The autonomous
 * edition does not call this. Pure and idempotent.
 */
export function assistedPolicy(policy: AutonomyPolicy): AutonomyPolicy {
  const next: AutonomyPolicy = {
    ...policy,
    permissions: { ...policy.permissions, unmatched: 'ask', network: 'ask' },
    files: { ...policy.files, writes: policy.files.writes === 'overlay-auto' ? 'overlay-gate' : policy.files.writes },
    gates: { ...policy.gates, steps: 'as-configured', checks: [], pullRequest: 'always', push: 'ask' },
    unattended: { ...policy.unattended, whenNobody: 'deny' }
  }
  return { ...next, preset: detectPreset(next) }
}

export const AUTONOMY_PRESETS: Record<Exclude<AutonomyPresetId, 'custom'>, () => AutonomyPolicy> = {
  supervised: supervisedPolicy,
  guarded: guardedPolicy,
  autonomous: autonomousPolicy
}

/** The policy a factory runs under: its own, else the app's default, else `supervised`. */
export function resolvePolicy(factory: { autonomy?: AutonomyPolicy | undefined }, settings: { autonomy?: AutonomyPolicy | undefined } = {}): AutonomyPolicy {
  return factory.autonomy ?? settings.autonomy ?? supervisedPolicy()
}

/** Which preset these values still equal, or `custom`. Compares the groups, not the `preset` label. */
export function detectPreset(policy: AutonomyPolicy): AutonomyPresetId {
  const strip = (p: AutonomyPolicy): string => JSON.stringify({ ...p, preset: undefined })
  for (const id of ['supervised', 'guarded', 'autonomous'] as const) if (strip(AUTONOMY_PRESETS[id]()) === strip(policy)) return id
  return 'custom'
}

/**
 * What a policy switches off compared with `supervised`, in plain words, for a warning badge. An empty list means
 * every safeguard is on.
 */
export function policyRelaxations(policy: AutonomyPolicy): string[] {
  const out: string[] = []
  if (policy.permissions.askFirst.length < DEFAULT_ASK_COMMANDS.length || !DEFAULT_ASK_COMMANDS.every((c) => policy.permissions.askFirst.includes(c)))
    out.push('The ask-first command list is shorter than the default')
  if (policy.permissions.unmatched === 'allow') out.push('Commands outside the allowed list run without asking')
  if (policy.permissions.network === 'allow') out.push('Web access runs without asking')
  if (policy.files.writes === 'direct' && policy.files.workspace === 'folder' && policy.permissions.unmatched === 'allow') out.push('Files are written straight into your project folder')
  if (policy.files.writes === 'overlay-auto') out.push('File changes are applied without a diff to approve')
  if (policy.gates.steps !== 'as-configured') out.push(policy.gates.steps === 'skip' ? 'Step gates are skipped' : 'Step gates approve themselves when checks pass')
  if (policy.gates.pullRequest !== 'always') out.push(policy.gates.pullRequest === 'off' ? 'Pull requests open without approval' : 'Pull requests open by themselves when checks pass')
  if (policy.gates.push === 'auto') out.push('Branches are pushed without asking')
  if (policy.unattended.whenNobody !== 'deny') out.push('Scheduled and CI runs may act without a person')
  return out
}

/**
 * Up to how many copies a for-each step starts without asking (ADR-0072). A policy may set it; otherwise the preset decides:
 * `supervised` and custom policies ask every time, `guarded` lets up to 5 through, `autonomous` up to 50.
 */
export function forEachAskAbove(policy: Pick<AutonomyPolicy, 'preset' | 'forEach'>): number {
  if (policy.forEach) return policy.forEach.askAbove
  return policy.preset === 'autonomous' ? 50 : policy.preset === 'guarded' ? 5 : 0
}
