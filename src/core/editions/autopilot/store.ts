import { z } from 'zod'
import { WorkItemRefSchema } from '@shared/domain'
import { STEER_MAX_CHARS, STEER_MAX_QUEUED } from '@shared/steer'
import { VERIFICATION_CATEGORIES } from '@shared/verification'
import type { EditionProjectConfig, TaskRow } from '@autopilot/shared/types'
import { defaultProjectConfig } from '@autopilot/shared/types'
import { MAX_SAMPLES, type SizeHistory } from '@autopilot/shared/projection'
import { readJson, writeJson } from '../../store/fs-util'
import { EditionProjectConfigSchema, parseProjectConfig } from './config'

/**
 * What the edition keeps beyond what the shared stores hold (`edition.json`, machine-local, never exported): each project's
 * setup, what finished tasks cost, the task rows the Work page shows, how far the promotion check has read, and the patterns
 * seen in more than one task. Every change is a read-modify-write behind one queue.
 */

const TaskRowSchema = z.object({
  projectId: z.string().regex(/^[\w-]+$/),
  taskId: z.string().max(100),
  title: z.string().max(200).default(''),
  ref: WorkItemRefSchema.optional(),
  phase: z.enum(['queued', 'working', 'waiting-checks', 'waiting-review', 'merged', 'promoted', 'blocked', 'paused', 'waiting-prerequisite']),
  size: z.enum(['S', 'M', 'L', 'XL']).optional(),
  agentState: z.string().max(120).optional(),
  runId: z.string().max(100).optional(),
  attempt: z.number().int().min(0).max(100).optional(),
  fixRunId: z.string().max(100).optional(),
  pullRequest: z.object({ repo: z.string().max(200), number: z.number().int().positive() }).optional(),
  fixAttempts: z.number().int().min(0).max(100).optional(),
  managerFixes: z.number().int().min(0).max(10).optional(),
  fixStartErrors: z.number().int().min(0).max(100).optional(),
  fixHeadSha: z.string().max(64).optional(),
  fixFinished: z.boolean().optional(),
  pendingSince: z.number().optional(),
  evidence: z.array(z.object({
    sha: z.string().max(64), at: z.number(), source: z.enum(['work', 'fix']),
    passed: z.array(z.enum(VERIFICATION_CATEGORIES)).max(20), failed: z.array(z.enum(VERIFICATION_CATEGORIES)).max(20),
    warnings: z.array(z.string().max(700)).max(10), paths: z.array(z.string().max(300)).max(200),
    risk: z.enum(['low', 'medium', 'high']), riskReasons: z.array(z.string().max(200)).max(10)
  })).max(8).optional(),
  needsPerson: z.array(z.enum(VERIFICATION_CATEGORIES)).max(20).optional(),
  fixCounts: z.object({ checks: z.number().int().min(0), review: z.number().int().min(0), merge: z.number().int().min(0) }).optional(),
  fixKind: z.enum(['checks', 'review', 'merge']).optional(),
  handledReviews: z.array(z.string().max(200)).max(50).optional(),
  fixReview: z.object({ id: z.string().max(200), comments: z.number().int().min(0).max(1000), replyTo: z.number().int().positive().optional() }).optional(),
  followUps: z.array(z.string().max(500)).max(20).optional(),
  spent: z.number().min(0).max(1).optional(),
  usedAtStart: z.number().optional(),
  reviewersRequested: z.boolean().optional(),
  mergedSha: z.string().max(80).optional(),
  mergedAt: z.number().optional(),
  blockedAt: z.number().optional(),
  worktreeRemoved: z.boolean().optional(),
  baseBranch: z.string().max(200).regex(/^[A-Za-z0-9._/-]+$/).optional(),
  baseMoves: z.number().int().min(0).max(5).optional(),
  pullRequestUrl: z.string().max(500).optional(),
  url: z.string().max(2000).optional(),
  scopeAsked: z.boolean().optional(),
  prerequisite: z.object({ check: z.enum(['lint', 'typecheck', 'format', 'test', 'build']) }).optional(),
  waitsFor: z.array(z.string().max(100)).max(5).optional(),
  waitedOn: z.array(z.enum(['lint', 'typecheck', 'format', 'test', 'build'])).max(5).optional(),
  resumes: z.number().int().min(0).max(10).optional(),
  flakyRetries: z.number().int().min(0).max(5).optional(),
  acceptedInherited: z.array(z.enum(['lint', 'typecheck', 'format', 'test', 'build'])).max(5).optional(),
  /** Paused by a cause every task shares (ADR-0174), not by a person. */
  held: z.boolean().optional(),
  messages: z.array(z.string().max(STEER_MAX_CHARS)).max(STEER_MAX_QUEUED).optional(),
  reason: z.string().max(500).optional(),
  updatedAt: z.number()
})

const FileSchema = z.object({
  projects: z.record(z.string(), z.unknown()).default({}),
  history: z.partialRecord(z.enum(['S', 'M', 'L', 'XL']), z.array(z.number().gt(0).max(1)).max(MAX_SAMPLES)).default({}),
  tasks: z.array(TaskRowSchema).max(2000).default([]),
  cursors: z.record(z.string(), z.string().max(200)).default({}),
  patterns: z.record(z.string(), z.array(z.string().max(100)).max(20)).default({}),
  /** Learned skills the person marked for a pull request into the project. */
  promoteSkills: z.array(z.string().max(100)).max(100).default([]),
  /** The pause switch, so that opening the app again does not start work a person had paused. */
  paused: z.boolean().default(false)
})
export type EditionFile = z.infer<typeof FileSchema>

export const MAX_TASK_ROWS = 2000

export class EditionStore {
  private chain: Promise<unknown> = Promise.resolve()
  constructor(private readonly file: string, private readonly now: () => number = Date.now) {}

  private async read(): Promise<EditionFile> {
    const parsed = FileSchema.safeParse((await readJson<unknown>(this.file).catch(() => undefined)) ?? {})
    return parsed.success ? parsed.data : FileSchema.parse({})
  }

  private exclusive<T>(work: () => Promise<T>): Promise<T> {
    const next = this.chain.catch(() => undefined).then(work)
    this.chain = next
    return next
  }

  private change<T>(work: (file: EditionFile) => T, shouldWrite: () => boolean = () => true): Promise<T> {
    return this.exclusive(async () => {
      const file = await this.read()
      const result = work(file)
      if (shouldWrite()) await writeJson(this.file, file)
      return result
    })
  }

  getConfig(projectId: string): Promise<EditionProjectConfig> {
    return this.exclusive(async () => {
      const raw = (await this.read()).projects[projectId]
      return raw === undefined ? defaultProjectConfig() : parseProjectConfig(raw)
    })
  }

  async setConfig(projectId: string, config: EditionProjectConfig): Promise<EditionProjectConfig> {
    const clean = EditionProjectConfigSchema.parse(config) as EditionProjectConfig
    return await this.change((file) => {
      file.projects[projectId] = clean
      return clean
    })
  }

  removeProject(projectId: string): Promise<void> {
    return this.change((file) => {
      delete file.projects[projectId]
      delete file.cursors[projectId]
      file.tasks = file.tasks.filter((t) => t.projectId !== projectId)
    })
  }

  paused(): Promise<boolean> {
    return this.exclusive(async () => (await this.read()).paused)
  }

  setPaused(paused: boolean): Promise<void> {
    return this.change((file) => {
      file.paused = paused
    })
  }

  projectIds(): Promise<string[]> {
    return this.exclusive(async () => Object.keys((await this.read()).projects))
  }

  history(): Promise<SizeHistory> {
    return this.exclusive(async () => (await this.read()).history as SizeHistory)
  }

  setHistory(history: SizeHistory): Promise<void> {
    return this.change((file) => {
      file.history = FileSchema.shape.history.parse(history)
    })
  }

  tasks(projectId?: string): Promise<TaskRow[]> {
    return this.exclusive(async () => (await this.read()).tasks.filter((t) => projectId === undefined || t.projectId === projectId) as TaskRow[])
  }

  /** Adds or updates a row. The project and the task id identify it. */
  upsertTask(row: Omit<TaskRow, 'updatedAt'> & { updatedAt?: number }): Promise<TaskRow> {
    let unchanged = false
    return this.change((file) => {
      // Text from a tracker or an error is not under our control: a title longer than the schema allows must not make every later
      // scheduler pass throw, so the two free-text fields are cut here, for every caller.
      const next = TaskRowSchema.parse({
        ...row,
        title: typeof row.title === 'string' ? row.title.slice(0, 200) : row.title,
        ...(typeof row.reason === 'string' ? { reason: row.reason.slice(0, 500) } : {}),
        updatedAt: row.updatedAt ?? this.now()
      }) as TaskRow
      const i = file.tasks.findIndex((t) => t.projectId === next.projectId && t.taskId === next.taskId)
      // The scheduler saves every waiting task at every evaluation: a row that would not change is not written again (one file holds them all).
      const before = i === -1 ? undefined : (file.tasks[i] as TaskRow)
      if (before && row.updatedAt === undefined && JSON.stringify({ ...before, updatedAt: 0 }) === JSON.stringify({ ...before, ...next, updatedAt: 0 })) {
        unchanged = true
        return before
      }
      if (i === -1) file.tasks.push(next)
      else file.tasks[i] = { ...(file.tasks[i] as TaskRow), ...next }
      if (file.tasks.length > MAX_TASK_ROWS) {
        const done = file.tasks.filter((t) => t.phase === 'promoted' || t.phase === 'merged').sort((a, b) => a.updatedAt - b.updatedAt)
        const drop = new Set(done.slice(0, file.tasks.length - MAX_TASK_ROWS))
        file.tasks = file.tasks.filter((t) => !drop.has(t as never))
      }
      return next
    }, () => !unchanged)
  }

  cursor(projectId: string): Promise<string | undefined> {
    return this.exclusive(async () => (await this.read()).cursors[projectId])
  }

  setCursor(projectId: string, value: string): Promise<void> {
    return this.change((file) => {
      file.cursors[projectId] = value.slice(0, 200)
    })
  }

  patterns(): Promise<Record<string, string[]>> {
    return this.exclusive(async () => (await this.read()).patterns)
  }

  setPatterns(patterns: Record<string, string[]>): Promise<void> {
    return this.change((file) => {
      file.patterns = FileSchema.shape.patterns.parse(patterns)
    })
  }
}
