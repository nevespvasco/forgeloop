import { z } from 'zod'
import { VERIFICATION_CATEGORIES } from '@shared/verification'
import { DEFAULT_PROD_BRANCHES, defaultProjectConfig, type EditionProjectConfig } from '@autopilot/shared/types'
import { branchIssues } from '@autopilot/shared/branch-guard'
import { parseRepoPin } from '@autopilot/shared/skills-policy'
import { followUpTargetIssues } from '@autopilot/shared/follow-up-target'

const name = z.string().trim().min(1).max(120)
/** The name of a script in `package.json`: never anything the shell would read as more than one word. */
const scriptName = z.string().trim().min(1).max(60).regex(/^[A-Za-z0-9][A-Za-z0-9:_.-]*$/)
const branch = z.string().trim().min(1).max(200).regex(/^[\w./*-]+$/)

export const EditionProjectConfigSchema = z.object({
  enabled: z.boolean().default(false),
  source: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('notion'), assigneeProperty: z.string().max(100).optional(), assigneeUserId: z.string().max(60).optional(), statusProperty: z.string().max(100).optional() }),
    z.object({ kind: z.literal('linear'), teamKey: z.string().max(20).optional() }),
    z.object({
      kind: z.literal('obsidian'),
      vaultId: z.string().max(60).optional(),
      folder: z.string().max(400).optional(),
      statusField: z.string().trim().min(1).max(59).default('status'),
      assigneeField: z.string().max(59).optional(),
      assigneeValue: z.string().max(120).optional()
    })
  ]).default({ kind: 'linear' }),
  followUpTarget: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('same') }),
    z.object({ kind: z.literal('notion') }),
    z.object({ kind: z.literal('linear'), teamKey: z.string().trim().max(20).regex(/^[A-Za-z0-9_-]*$/).optional() }),
    z.object({ kind: z.literal('obsidian'), vaultId: z.string().max(60).optional(), folder: z.string().max(400).optional() })
  ]).optional(),
  readyStates: z.array(name).max(10).default([]),
  stateMap: z.object({ taken: name.optional(), 'pr-opened': name.optional(), 'merged-integration': name.optional(), promoted: name.optional(), blocked: name.optional() }).default({}),
  integrationBranch: branch.default('develop'),
  prodBranches: z.array(branch).max(10).default([...DEFAULT_PROD_BRANCHES]),
  promotion: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('none') }),
    z.object({ kind: z.literal('deployment'), environment: name }),
    z.object({ kind: z.literal('release') }),
    z.object({ kind: z.literal('branch'), branch })
  ]).default({ kind: 'none' }),
  reviewers: z.object({ users: z.array(z.string().max(60)).max(20).default([]), teams: z.array(z.string().max(80)).max(10).default([]) }).default({ users: [], teams: [] }),
  maxFixAttempts: z.number().int().min(1).max(10).default(5),
  maxActiveTasks: z.number().int().min(1).max(50).nullable().default(1),
  reserveFraction: z.number().min(0).max(0.6).default(0.2),
  maxSubagents: z.number().int().min(0).max(4).default(2),
  skillRepos: z.array(z.string().max(200)).max(30).default([]),
  learnSkills: z.boolean().default(false),
  requireEvidence: z.boolean().default(true),
  mergeWithoutApproval: z.boolean().default(false),
  /** Trial (ADR-0165): the merge gate decides and says what it would do, and merges nothing. */
  mergeTrial: z.boolean().default(false),
  /** When a change touches the UI and no end-to-end spec covers it, run the whole end-to-end script once per task (ADR-0167). Slow, so off by default. */
  e2eWholeSuite: z.boolean().default(false),
  managerActs: z.boolean().default(false),
  /** Let the model choose extra review categories (security, ui, data…). Off: only the project's checks, the task coverage, the code review, and what rules and the diff ask for. */
  modelChecks: z.boolean().default(false),
  /** Plan on the strong tier, then build on the middle one (ADR-0159). Off: the strong tier builds, as before. Only for tasks of size M and L. */
  planThenBuild: z.boolean().default(false),
  /** Unmeasured ways of working, all off (ADR-0171). */
  experiments: z.object({ leanReviewers: z.boolean().default(false), lowEffortBuild: z.boolean().default(false), testMap: z.boolean().default(false), freeSlotWhileChecking: z.boolean().default(false) })
    .default({ leanReviewers: false, lowEffortBuild: false, testMap: false, freeSlotWhileChecking: false }),
  /** A notice (never a stop) every so many tokens and minutes a task has used. Each part can be switched off with 0. */
  notify: z.object({ enabled: z.boolean().default(true), everyTokens: z.number().int().min(0).max(1_000_000_000).default(1_000_000), everyMinutes: z.number().int().min(0).max(10_080).default(15) }).default({ enabled: true, everyTokens: 1_000_000, everyMinutes: 15 }),
  gateRules: z.array(z.object({ pathPrefix: z.string().trim().min(1).max(120).regex(/^[\w./-]+$/), category: z.enum(VERIFICATION_CATEGORIES) })).max(20).default([]),
  prodHosts: z.array(z.string().trim().max(200)).max(30).default([]),
  envOverrides: z.array(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,100}$/)).max(100).default([]),
  prodKeyExceptions: z.array(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,100}$/)).max(100).default([]),
  /** Script names of `package.json`; a project without the field gets both lists empty (ADR-0151). */
  testScripts: z.object({ allow: z.array(scriptName).max(12).default([]), block: z.array(scriptName).max(30).default([]) }).default({ allow: [], block: [] }),
  /** How to start the web app for a task's worktree (ADR-0134); its rules are `appIssues`. */
  app: z.object({ command: z.string().max(500), url: z.string().max(2000) }).optional()
})

/** A config from disk or the UI, with every missing part defaulted. A damaged one becomes the default, switched off. */
export function parseProjectConfig(raw: unknown): EditionProjectConfig {
  const parsed = EditionProjectConfigSchema.safeParse(raw)
  return parsed.success ? (parsed.data as EditionProjectConfig) : defaultProjectConfig()
}

/** What stops autonomy from being switched on, in words for the person. */
export function configIssues(config: EditionProjectConfig, existingBranches?: readonly string[]): string[] {
  const issues = branchIssues(config, existingBranches)
  if (config.source.kind === 'obsidian') {
    const { vaultId, folder, assigneeField, assigneeValue } = config.source
    if (!vaultId) issues.push('Choose the Obsidian vault of this project.')
    if (!folder?.trim()) issues.push('Choose the folder of the task notes.')
    if (!assigneeField?.trim() || !assigneeValue?.trim()) issues.push('Say whose notes to take: the assignee field and your name in it are required.')
  }
  issues.push(...followUpTargetIssues(config))
  if (config.readyStates.length === 0) issues.push('Say which state of your tasks means "ready".')
  if (!config.stateMap.taken) issues.push('Choose the state a task moves to when work starts, so you can see it in your tracker.')
  for (const repo of config.skillRepos) if (!parseRepoPin(repo)) issues.push(`"${repo}" is not a pinned skill source. Use owner/repo@<full commit hash>.`)
  return issues
}
