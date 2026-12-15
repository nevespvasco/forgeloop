import type { DeviceActionName, RunEvent, StepRun, WebActionName } from '@shared/domain'
import { explainModelSource } from '@shared/model-strategy'
import { VERIFICATION_LABEL } from '@shared/verification'
import { formatBytes, formatCost, formatUsage } from '../../lib/format'
import { currentLevels } from '../../lib/levels'

/** What a CLI provider asked to run (ADR-0034): `$ pnpm test` for the shell, `Tool: summary` for anything else. Capped for a one-line list. */
function commandLine(command: { tool: string; text: string }): string {
  const text = command.text.replace(/\s+/g, ' ').trim()
  const short = text.length > 160 ? `${text.slice(0, 160)}…` : text
  return command.tool === 'Bash' ? `$ ${short}` : `${command.tool}: ${short}`
}

const ACTION_NAMES: Record<DeviceActionName | WebActionName, string> = {
  'start-server': 'Start the server',
  'wait-ready': 'Wait for the server',
  'open-browser': 'Open in the browser',
  uninstall: 'Uninstall',
  install: 'Install',
  'clear-data': 'Clear data',
  launch: 'Launch',
  'open-url': 'Open link',
  test: 'Run tests',
  screenshot: 'Screenshot'
}

const EVENT_LABELS: Record<RunEvent['type'], string> = {
  'run.started': 'Run started',
  'run.finished': 'Run finished',
  'run.notice': 'Heads-up',
  'run.steer': 'Message to the task',
  'step.started': 'Step started',
  'step.delta': 'Output received',
  'step.finished': 'Step finished',
  'step.ledger': 'Slices',
  'approval.requested': 'Waiting for you',
  'approval.resolved': 'You decided',
  'questions.answered': 'Questions answered',
  'memory.saved': 'Saved to memory',
  'skill.used': 'Skill used',
  'device.ready': 'Device ready',
  'device.action': 'Device action',
  'device.released': 'Device released',
  'web.ready': 'Web app ready',
  'artifact.applied': 'File applied',
  'artifact.refused': 'File not applied',
  'git.committed': 'Committed',
  'git.pushed': 'Pushed',
  'workspace.created': 'Workspace created',
  'pr.opened': 'Pull request opened',
  'ci.watch.added': 'Following its checks',
  'integration.published': 'Sent to an integration',
  'policy.decision': 'Decided by policy',
  'verification.planned': 'Checks chosen',
  'verification.round': 'Verification round',
  'condition.judged': 'AI answered a condition',
  'step.thought': 'Agent reasoning',
  'step.plan': 'Agent plan',
  'step.tool': 'Agent tool call',
  'step.follow-ups': 'Follow-ups noted',
  'follow-up.started': 'Run started from a follow-up',
  'follow-up.dismissed': 'Follow-up dismissed'
}

/** The audit trail's name for an event, in words a person would use; the raw type stays available as a tooltip. */
export function eventLabel(type: RunEvent['type']): string {
  // An event type from a newer build (an imported or older run) still shows its raw name.
  return (EVENT_LABELS as Partial<Record<string, string>>)[type] ?? type
}

export function describeEvent(event: RunEvent): string {
  switch (event.type) {
    case 'run.started':
      return `${event.run.factoryName} · ${event.run.factory.steps.length} top-level steps`
    case 'step.started':
      return `${event.step.title} (${event.step.path})${stepModel(event.step)}`
    case 'step.delta':
      return `${event.path} · +${event.text.length} chars`
    case 'run.notice':
      return event.message
    case 'run.steer':
      return `${event.state === 'queued' ? 'Sent' : `Read by ${event.path ?? 'a step'}`}: ${event.text.slice(0, 200)}`
    case 'step.finished':
      return `${event.step.title} → ${event.step.status}${event.step.exitCode !== undefined ? ` · ${event.step.exitCode === null ? 'killed' : `exit ${event.step.exitCode}`}` : ''}${event.step.usage ? ` · ${formatUsage(event.step.usage)}${costSuffix(event.step.usage)}` : ''}${event.step.error ? ` · ${event.step.error}` : ''}`
    case 'step.thought':
      return `${event.path} · reasoning · ${event.text.length} chars`
    case 'step.plan':
      return `${event.path} · plan · ${event.entries.length} ${event.entries.length === 1 ? 'entry' : 'entries'}`
    case 'step.ledger':
      return `${event.path} · slices · ${event.ledger.done.length} of ${event.ledger.items.length} built${event.ledger.failedChecks.length > 0 ? ` · ${event.ledger.failedChecks.length} with failing checks` : ''}`
    case 'step.tool':
      return `${event.path} · ${event.call.kind} · ${event.call.title} · ${event.call.status}`
    case 'condition.judged':
      return `${event.path} · “${event.question}” → ${event.outcome === 'unavailable' ? `no answer${event.reason ? ` (${event.reason})` : ''}` : `${event.outcome}${event.probability !== undefined ? ` · ${Math.round(event.probability * 100)}% yes` : ''}`}`
    case 'verification.planned':
      return event.categories.map((c) => `${VERIFICATION_LABEL[c]} (${(event.sources[c] ?? []).join(', ')})`).join(' · ')
    case 'verification.round':
      return `round ${event.round} · ${event.results.map((r) => `${VERIFICATION_LABEL[r.category]}: ${r.verdict}${r.findings.length ? ` (${r.findings.length} to fix)` : ''}`).join(' · ')}`
    case 'policy.decision':
      return `${event.path} · ${event.request} → ${event.verdict} (${event.ruleId})`
    case 'approval.requested':
      return `${event.gate} gate · ${event.step.title}${event.step.kind === 'command' && event.step.command ? ` · $ ${event.step.command}` : ''}${event.step.pendingCommand ? ` · ${commandLine(event.step.pendingCommand)}` : ''}`
    case 'approval.resolved':
      return `${event.command ? (event.action === 'approve' ? 'allowed' : 'denied') : event.retry ? 'rejected, retry requested' : event.action}${event.edited ? ' (output edited)' : ''} · ${event.path}${event.command ? ` · ${commandLine(event.command)}` : ''}${event.reason ? ` · ${event.command ? 'reason' : 'feedback'}: “${event.reason}”` : ''}`
    case 'questions.answered':
      return `${event.path} · round ${event.round} · ${event.auto ? 'suggested answers used, nobody was there' : 'you answered'} · ${event.answers.map((a) => `${a.question} → ${a.answer}${a.other ? ' (own words)' : a.recommended ? ' (suggested)' : ''}`).join(' | ')}`
    case 'memory.saved':
      return `entry ${event.entryId} · ${event.path}`
    case 'skill.used':
      return `${event.name} (${event.source}) · sha256 ${event.sha256.slice(0, 12)} · ${event.files} ${event.files === 1 ? 'file' : 'files'}${event.truncated ? ' · truncated to budget' : ''}${event.trusted ? '' : ' · approved at the gate (not yet trusted)'} · ${event.path}`
    case 'device.ready':
      return `${event.device.label}${event.device.reused ? ' · already ready' : event.device.bootedByForgeloop ? ` · booted in ${Math.round(event.device.bootMs / 1000)}s` : ''} · ${event.path}`
    case 'device.action':
      return `${ACTION_NAMES[event.action]} · ${event.ok ? 'ok' : 'failed'} · ${(event.ms / 1000).toFixed(1)}s${event.detail ? ` · ${event.detail.split('\n')[0]}` : ''} · ${event.path}`
    case 'web.ready':
      return `${event.web.url} · ${event.web.reused ? 'already running' : `answered after ${(event.web.readyMs / 1000).toFixed(1)}s`} · ${event.path}`
    case 'device.released':
      return `${event.label}${event.shutDown ? ' · shut down' : ' · left running'}`
    case 'artifact.applied':
      return `${event.file} · ${formatBytes(event.bytes)}`
    case 'artifact.refused':
      return event.reason === 'protected' ? `${event.file} · put back to how the task found it${event.detail ? `: ${event.detail}` : ''}` : `${event.file} · its block never closed, so the answer looks cut short`
    case 'git.committed':
      return `${event.sha} · ${event.files.length} ${event.files.length === 1 ? 'file' : 'files'} · ${event.message}`
    case 'git.pushed':
      return `${event.repo} · ${event.branch} · ${event.sha.slice(0, 7)} via ${event.remote}`
    case 'workspace.created':
      return `${event.mode === 'worktree' ? 'worktree' : 'branch'} ${event.branch}${event.base ? ` from ${event.base}` : ''} · ${event.path}`
    case 'pr.opened':
      return `${event.repo}#${event.number} · ${event.head} → ${event.base}${event.draft ? ' · draft' : ''}${event.existing ? ' · already open, updated' : ''} · ${event.url}`
    case 'ci.watch.added':
      return `${event.repo}#${event.number}${event.autoFix ? ' · proposes a fix when checks fail' : ''}`
    case 'integration.published':
      return `${event.destination} · ${formatBytes(event.bytes)} · ${event.path}`
    case 'step.follow-ups':
      return `${event.path} · ${event.items.map((i) => i.title).join(' | ')}`
    case 'follow-up.started':
      return `${event.followUpId} · run ${event.startedRunId}`
    case 'follow-up.dismissed':
      return event.followUpId
    case 'run.finished':
      return `${event.status}${event.error ? ` · ${event.error}` : ''} · ${formatUsage(event.usage)}${costSuffix(event.usage)}`
  }
}

/** ` · Claude CLI · opus (step override)` for model steps; empty for commands and groups. */
function stepModel(step: StepRun): string {
  const label = [step.providerName ?? step.providerId, step.model].filter(Boolean).join(' · ')
  if (!label) return ''
  return ` · ${label}${step.modelSource ? ` (${explainModelSource(step.modelSource, currentLevels())})` : ''}`
}

function costSuffix(usage: { costUsd?: number }): string {
  const cost = formatCost(usage)
  return cost ? ` · ${cost} (estimate)` : ''
}

export function eventTone(event: RunEvent): 'neutral' | 'info' | 'success' | 'warning' | 'error' | 'accent' {
  switch (event.type) {
    case 'run.started':
      return 'accent'
    case 'run.notice':
      return 'warning'
    case 'run.steer':
      return 'accent'
    case 'step.started':
    case 'step.delta':
    case 'step.thought':
      return 'info'
    case 'step.plan':
    case 'step.ledger':
    case 'follow-up.dismissed':
      return 'neutral'
    case 'step.follow-ups':
    case 'follow-up.started':
      return 'info'
    case 'step.tool':
      return event.call.status === 'failed' ? 'warning' : 'neutral'
    case 'step.finished':
      return event.step.status === 'failed' ? 'error' : 'success'
    case 'condition.judged':
      return event.outcome === 'yes' ? 'success' : event.outcome === 'no' ? 'neutral' : 'warning'
    case 'verification.planned':
      return 'accent'
    case 'verification.round':
      return event.results.every((r) => r.verdict === 'pass') ? 'success' : 'warning'
    case 'policy.decision':
      return event.verdict === 'deny' ? 'warning' : event.verdict === 'allow' ? 'success' : 'info'
    case 'approval.requested':
    case 'artifact.refused':
      return 'warning'
    case 'approval.resolved':
      return event.retry ? 'warning' : event.action === 'reject' ? 'error' : 'success'
    case 'questions.answered':
      return event.auto ? 'info' : 'success'
    case 'memory.saved':
    case 'artifact.applied':
    case 'device.released':
      return 'neutral'
    case 'device.ready':
    case 'web.ready':
      return 'info'
    case 'device.action':
      return event.ok ? 'success' : 'warning'
    case 'skill.used':
      return event.trusted ? 'accent' : 'warning'
    case 'git.committed':
    case 'git.pushed':
    case 'workspace.created':
    case 'pr.opened':
    case 'ci.watch.added':
    case 'integration.published':
      return 'success'
    case 'run.finished':
      return event.status === 'succeeded' ? 'success' : event.status === 'failed' ? 'error' : 'neutral'
  }
}
