import { useState } from 'react'
import type { StepRun } from '@shared/domain'
import { api } from '@/api'
import { Button } from '@/components/Button'
import { Icon } from '@/components/Icon'
import { PullRequestPlanView } from './PullRequestPlanView'
import { errorMessage } from '@/lib/errors'
import type { ApprovalGate } from '@/lib/runReducer'
import { MAX_STEP_RETRIES, retryLabel } from '@/lib/runs'
import { confirm } from '@/state/confirm'
import { toast } from '@/state/toasts'

interface Props {
  runId: string
  step: StepRun
  gate: ApprovalGate
  /** Working directory of command steps (the factory's project folder). */
  projectPath?: string
}

type Busy = 'approve' | 'reject' | 'retry'

/** Inline human-in-the-loop controls for a step waiting on a gate. */
export function ApprovalPanel({ runId, step, gate, projectPath }: Props) {
  const [edited, setEdited] = useState(step.output)
  const [reason, setReason] = useState('')
  const [rejecting, setRejecting] = useState(false)
  const [busy, setBusy] = useState<Busy>()
  const isCommand = step.kind === 'command' && gate === 'before'
  const isDevice = step.kind === 'device' && gate === 'before'
  // A pull request is shown as the plan core worked out. What is written is that plan, so there is no text to edit here.
  const plan = step.kind === 'pull-request' && gate === 'after' ? step.pullRequest?.plan : undefined
  // Only a pull request a model wrote can be asked again; templates would give the same text.
  const canRetry = !plan || !!step.providerId
  const changed = !plan && gate === 'after' && edited !== step.output
  const retries = step.retries ?? 0
  const retriesLeft = MAX_STEP_RETRIES - retries
  const untrustedSkills = gate === 'before' ? (step.skills ?? []).filter((k) => !k.trusted) : []

  const send = async (kind: Busy, decision: Parameters<typeof api.runs.resolveApproval>[2]): Promise<void> => {
    setBusy(kind)
    try {
      await api.runs.resolveApproval(runId, step.path, decision)
    } catch (error) {
      toast.error(`Could not ${kind === 'retry' ? 'reject and retry' : kind}`, errorMessage(error))
      setBusy(undefined)
    }
  }

  const approve = (): Promise<void> => send('approve', { action: 'approve', ...(changed ? { editedOutput: edited } : {}) })
  const reject = (): Promise<void> => send('reject', { action: 'reject', ...(reason.trim() ? { reason: reason.trim() } : {}) })
  const retry = (): Promise<void> => send('retry', { action: 'reject', retry: true, ...(reason.trim() ? { reason: reason.trim() } : {}) })

  const stopRun = async (): Promise<void> => {
    const ok = await confirm({
      title: 'Stop the run?',
      message: 'Rejecting cancels this run and records your reason in the audit trail. To give the step another attempt, use "Reject & retry" instead.',
      confirmLabel: 'Reject and stop',
      danger: true
    })
    if (ok) await reject()
  }

  return (
    <section className="approval" aria-label={isCommand ? 'Approve command' : isDevice ? 'Approve device step' : plan ? 'Approve pull request' : 'Approval required'}>
      <div className="approval__head">
        <Icon name={isCommand ? 'terminal' : isDevice ? 'phone' : plan ? 'branch' : 'pause'} size={16} />
        <strong>{isCommand ? 'This step runs a shell command' : isDevice ? 'This step starts a device and runs your project’s code on it' : plan ? 'This step opens a pull request' : gate === 'before' ? 'Step will run with this prompt' : 'Review and edit the output'}</strong>
        <span className="muted">
          {isCommand || isDevice
            ? 'Nothing runs until you approve. Reject stops the run.'
            : plan
              ? `Nothing is committed, pushed or opened until you approve. Reject stops the run${canRetry ? '; Reject & retry asks the model again with your feedback' : ''}.`
            : gate === 'before'
              ? 'Approve to call the model, or reject to stop the run.'
              : 'Your edits replace the output passed to the next step.'}
        </span>
      </div>

      {untrustedSkills.length > 0 ? (
        <div className="callout callout--warning" role="note">
          <Icon name="alert" size={16} />
          <div className="callout__body">
            <div className="callout__title">This step uses skills you have not trusted</div>
            {untrustedSkills.map((k) => `${k.name} (${k.source}, sha256 ${k.sha256.slice(0, 12)})`).join(', ')}. Their text is added to the model's instructions. Approving uses them this once; review and trust the exact content in the step's skill picker (Design tab) or Settings → Skills to stop being asked. Nothing in a skill is run.
          </div>
        </div>
      ) : null}

      {isDevice ? (
        <div className="approval__device">
          <ol aria-label="What this step will do">
            {(step.prompt ?? '').split('\n').filter(Boolean).map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ol>
          <p className="faint">
            Run from <code>{projectPath ?? 'no project folder'}</code>. Nothing here is templated and nothing goes through a shell: each value is passed to <code>adb</code>, <code>xcrun</code> or Gradle as its own argument.
          </p>
        </div>
      ) : isCommand ? (
        <dl className="approval__command">
          <div>
            <dt>Command</dt>
            <dd><pre className="approval__command-text" tabIndex={0} aria-label="Command to run"><span aria-hidden="true">$ </span>{step.command || '(empty command)'}</pre></dd>
          </div>
          <div>
            <dt>Working directory</dt>
            <dd>
              {projectPath ? <code>{projectPath}</code> : <span className="approval__missing">No project folder is set, so this command cannot run.</span>}
            </dd>
          </div>
          <p className="faint">Run with <code>sh -c</code>. It is not templated: model output can never change this text.</p>
        </dl>
      ) : gate === 'before' ? (
        <pre className="approval__prompt" tabIndex={0} aria-label="Rendered prompt">{step.prompt ?? '(prompt not available)'}</pre>
      ) : (
        <>
          {plan ? (
            <PullRequestPlanView plan={plan} />
          ) : (
            <textarea
              className="input input--mono approval__edit"
              aria-label="Step output"
              rows={12}
              value={edited}
              onChange={(e) => setEdited(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                  e.preventDefault()
                  void approve()
                }
              }}
            />
          )}
          {canRetry ? (
          <div className="field">
            <label className="field__label" htmlFor={`feedback-${step.path}`}>Feedback for a retry</label>
            <textarea
              id={`feedback-${step.path}`}
              className="input approval__feedback"
              rows={3}
              value={reason}
              placeholder="What should be different? The step re-runs with this as {{feedback}} and the rejected output as {{rejected}}."
              onChange={(e) => setReason(e.target.value)}
            />
            <p className="field__hint">
              {retries > 0 ? `${retryLabel(retries)} so far. ` : ''}
              {retriesLeft > 0 ? `${retriesLeft} retr${retriesLeft === 1 ? 'y' : 'ies'} left for this step.` : 'No retries left for this step; rejecting now stops the run.'}
            </p>
          </div>
          ) : null}
        </>
      )}

      {gate === 'before' && rejecting ? (
        <input
          className="input"
          aria-label="Reason for rejecting (optional)"
          placeholder="Reason (optional)"
          value={reason}
          autoFocus
          onChange={(e) => setReason(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void reject()
            else if (e.key === 'Escape') {
              e.stopPropagation()
              setRejecting(false)
            }
          }}
        />
      ) : null}

      <div className="approval__actions">
        {changed ? <span className="faint">Output edited</span> : null}
        <span className="spacer" />
        {gate === 'after' ? (
          <>
            <Button variant="danger" icon="x" loading={busy === 'reject'} disabled={busy !== undefined && busy !== 'reject'} onClick={() => void stopRun()} title="Stops the run">
              Reject
            </Button>
            {canRetry ? (
            <Button
              icon="refresh"
              loading={busy === 'retry'}
              disabled={(busy !== undefined && busy !== 'retry') || retriesLeft <= 0}
              onClick={() => void retry()}
              title={retriesLeft <= 0 ? 'Retry limit reached' : 'Re-run this step with your feedback'}
            >
              Reject &amp; retry
            </Button>
            ) : null}
            <Button variant="primary" icon="check" loading={busy === 'approve'} disabled={busy !== undefined && busy !== 'approve'} onClick={() => void approve()}>
              {plan ? (plan.commit ? 'Commit, push & open PR' : 'Push & open PR') : changed ? 'Approve edited output' : 'Approve'}
            </Button>
          </>
        ) : rejecting ? (
          <>
            <Button variant="ghost" onClick={() => setRejecting(false)} disabled={busy !== undefined}>Back</Button>
            <Button variant="danger" icon="x" loading={busy === 'reject'} disabled={busy === 'approve'} onClick={() => void reject()}>Confirm reject</Button>
          </>
        ) : (
          <>
            <Button variant="danger" icon="x" disabled={busy !== undefined} onClick={() => setRejecting(true)}>Reject…</Button>
            <Button
              variant="primary"
              className={isCommand ? 'approval__run-command' : undefined}
              icon={isCommand ? 'terminal' : 'check'}
              loading={busy === 'approve'}
              disabled={busy === 'reject' || (isCommand && !projectPath)}
              onClick={() => void approve()}
            >
              {isCommand ? 'Run command' : 'Approve & run'}
            </Button>
          </>
        )}
      </div>
    </section>
  )
}
