import { z } from 'zod'
import { VERIFICATION_CATEGORIES } from '@shared/verification'
import { DEFAULT_PROD_BRANCHES, defaultProjectConfig, type EditionProjectConfig } from '@autopilot/shared/types'
import { branchIssues } from '@autopilot/shared/branch-guard'
import { parseRepoPin } from '@autopilot/shared/skills-policy'

const name = z.string().trim().min(1).max(120)
const branch = z.string().trim().min(1).max(200).regex(/^[\w./*-]+$/)

export const EditionProjectConfigSchema = z.object({
  enabled: z.boolean().default(false),
  source: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('notion'), assigneeProperty: z.string().max(100).optional(), assigneeUserId: z.string().max(60).optional(), statusProperty: z.string().max(100).optional() }),
    z.object({ kind: z.literal('linear'), teamKey: z.string().max(20).optional() })
  ]).default({ kind: 'linear' }),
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
  gateRules: z.array(z.object({ pathPrefix: z.string().trim().min(1).max(120).regex(/^[\w./-]+$/), category: z.enum(VERIFICATION_CATEGORIES) })).max(20).default([]),
  prodHosts: z.array(z.string().trim().max(200)).max(30).default([]),
  envOverrides: z.array(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,100}$/)).max(100).default([]),
  prodKeyExceptions: z.array(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,100}$/)).max(100).default([])
})

/** A config from disk or the UI, with every missing part defaulted. A damaged one becomes the default, switched off. */
export function parseProjectConfig(raw: unknown): EditionProjectConfig {
  const parsed = EditionProjectConfigSchema.safeParse(raw)
  return parsed.success ? (parsed.data as EditionProjectConfig) : defaultProjectConfig()
}

/** What stops autonomy from being switched on, in words for the person. */
export function configIssues(config: EditionProjectConfig, existingBranches?: readonly string[]): string[] {
  const issues = branchIssues(config, existingBranches)
  if (config.readyStates.length === 0) issues.push('Say which state of your tasks means "ready".')
  if (!config.stateMap.taken) issues.push('Choose the state a task moves to when work starts, so you can see it in your tracker.')
  for (const repo of config.skillRepos) if (!parseRepoPin(repo)) issues.push(`"${repo}" is not a pinned skill source. Use owner/repo@<full commit hash>.`)
  return issues
}
