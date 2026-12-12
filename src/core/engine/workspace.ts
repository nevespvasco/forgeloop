import type { StagedFile, CommandAccess, Step, StepRun } from '@shared/domain'
import { AppError } from '../errors'
import { decide, describeRequest, type PolicyRequest } from '../policy/decide'
import type { AgentWorkspace } from '../providers/types'
import type { Ctx } from './common'
import type { Fns, RunContext } from './context'

export function makeWorkspace(c: RunContext): Pick<Fns, 'buildWorkspace' | 'selectorOf'> {
  const { options, run, host, policy, attended, allowAlways } = c
  const emit: Fns['emit'] = (...args: Parameters<Fns['emit']>) => c.fns.emit(...args)
  const awaitDecision: Fns['awaitDecision'] = (...args: Parameters<Fns['awaitDecision']>) => c.fns.awaitDecision(...args)
  const commandGate: Fns['commandGate'] = (...args: Parameters<Fns['commandGate']>) => c.fns.commandGate(...args)

  const buildWorkspace = (
    stepRun: StepRun, ctx: Ctx, projectPath: string | undefined, access: { commandAccess?: CommandAccess; allowEdits: boolean }
  ): { workspace?: AgentWorkspace; finish: (succeeded: boolean) => Promise<void> } => {
    const wantsFiles = policy && projectPath && (policy.files.writes !== 'direct' || policy.terminals.via === 'app')
    if (!policy || !projectPath || !wantsFiles) return { finish: async () => undefined }
    // Fails closed: a host that cannot stage files and run terminals for the agent does not run it with direct access.
    const kit = host.workspace
    if (!kit) throw new AppError('This host cannot give an agent staged files or terminals.', 'invalid')
    const ov = (c.overlay ??= kit.overlay(projectPath))
    const stagedHere = new Set<string>()
    let stepBytes = 0
    const writeMode = policy.files.writes
    const terminals = policy.terminals.via === 'app' ? kit.terminals(projectPath, policy.terminals) : undefined

    const askWrite = async (rel: string): Promise<void> => {
      const request: PolicyRequest = { kind: 'fs.write', path: rel }
      const d = decide(request, { policy, attended, allowEdits: access.allowEdits, allowAlways, paused: host.autonomy?.paused() === true })
      if (d.verdict === 'allow' || d.verdict === 'deny') {
        await emit({ type: 'policy.decision', path: stepRun.path, request: describeRequest(request), verdict: d.verdict, ruleId: d.ruleId })
        if (d.verdict === 'deny') throw new AppError(`Refused by the autonomy policy (${d.ruleId}).`, 'invalid')
        return
      }
      const decision = await awaitDecision(stepRun, 'command', ctx, { tool: 'write', text: rel })
      await emit({ type: 'approval.resolved', path: stepRun.path, action: decision.action === 'approve' ? 'approve' : 'reject', edited: false, command: { tool: 'write', text: rel } })
      if (decision.action !== 'approve') throw new AppError('You refused that file change.', 'invalid')
    }

    const workspace: AgentWorkspace = {
      readFile: (path, opts) => ov.read(path, opts),
      writeFile: async (path, content) => {
        const rel = ov.toRelative(path)
        await askWrite(rel)
        if (writeMode === 'direct') {
          const written = await kit.writeArtifact(projectPath, { file: rel, content })
          await emit({ type: 'artifact.applied', file: written.file, bytes: written.bytes })
          return
        }
        ov.stage(rel, content, { maxFilesPerStep: policy.files.maxFilesPerStep, alreadyStaged: stagedHere, stepBytes })
        stepBytes += new TextEncoder().encode(content).length
        stagedHere.add(rel)
      },
      ...(terminals
        ? {
            terminals: {
              create: async (req: { command: string; args?: string[]; cwd?: string | null; outputByteLimit?: number | null }) => {
                const argv = kit.argvOf(req)
                const answer = await commandGate(stepRun, { tool: 'terminal', text: argv.join(' '), toolKind: 'execute' }, ctx, access)
                if (!answer.allow) throw new AppError(answer.reason ?? 'Refused.', 'invalid')
                return terminals.create(req, ctx.signal)
              },
              output: (id: string) => terminals.output(id),
              waitForExit: (id: string) => terminals.waitForExit(id),
              kill: (id: string) => terminals.kill(id),
              release: (id: string) => terminals.release(id)
            }
          }
        : {})
    }

    return {
      workspace,
      finish: async (succeeded) => {
        await terminals?.dispose()
        if (stagedHere.size === 0) return
        const files: StagedFile[] = ov.snapshot(stagedHere)
        stepRun.staged = files
        if (writeMode === 'overlay-auto' && succeeded) {
          for (const f of files) {
            const written = await kit.writeArtifact(projectPath, f)
            await emit({ type: 'artifact.applied', file: written.file, bytes: written.bytes })
          }
        }
      }
    }
  }

  const selectorOf = (step: Step, escalate: boolean | undefined) => ({
    providerId: step.providerId,
    model: step.model,
    kind: step.kind,
    ...(step.tier ? { tier: step.tier } : {}),
    ...(escalate ? { escalate: true } : {}),
    ...(options.override ? { override: options.override } : {}),
    providerTierModels: run.providerTierModels ?? null
  })

  return { buildWorkspace, selectorOf }
}
