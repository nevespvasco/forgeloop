import { useState } from 'react'
import type { StepRun } from '@shared/domain'
import { api } from '@/api'
import { Button } from '@/components/Button'
import { Card } from '@/components/Card'
import { CodeBlock } from '@/components/CodeBlock'
import { Field, Segmented } from '@/components/Fields'
import { Icon } from '@/components/Icon'
import { KeyValue } from '@/components/KeyValue'
import { Markdown } from '@/components/Markdown'
import { GatePanelHead } from './GatePanelHead'
import { PullRequestPlanView } from './PullRequestPlanView'
import { errorMessage } from '@/lib/errors'
import { pluralize } from '@/lib/format'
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
  const [editing, setEditing] = useState(false)
  const isCommand = step.kind === 'command' && gate === 'before'
  const isDevice = step.kind === 'device' && gate === 'before'
  // A for-each step asks before its copies start (ADR-0072): the "prompt" is the list of items.
  const isEach = step.kind === 'for-each'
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

  const approve = async (): Promise<void> => {
    // Feedback only reaches the model through "Try again"; approving with it typed would quietly throw it away.
    if (gate === 'after' && !plan && reason.trim()) {
      const ok = await confirm({
        title: 'Approve without using your feedback?',
        message: 'You wrote feedback, but it is only used when you choose "Try again with feedback". Approving ignores it.',
        confirmLabel: 'Approve anyway'
      })
      if (!ok) return
    }
    await send('approve', { action: 'approve', ...(changed ? { editedOutput: edited } : {}) })
  }
  const reject = (): Promise<void> => send('reject', { action: 'reject', ...(reason.trim() ? { reason: reason.trim() } : {}) })
  const retry = (): Promise<void> => send('retry', { action: 'reject', retry: true, ...(reason.trim() ? { reason: reason.trim() } : {}) })

  const stopRun = async (): Promise<void> => {
    const ok = await confirm({
      title: 'Stop the run?',
      message: 'This stops the run and records your reason in the history. You can resume it later. To give the step another attempt, use "Try again with feedback" instead.',
      confirmLabel: 'Stop run',
      danger: true
    })
    if (ok) await reject()
  }

  return (
    <Card
      tone="accent"
      className="approval"
      data-approval-panel
      aria-busy={busy !== undefined || undefined}
      onKeyDown={(e) => {
        // Ctrl/Cmd+Enter approves what is on screen, except a command or device step, which only a click starts.
        if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !isCommand && !isDevice && busy === undefined && !rejecting) {
          e.preventDefault()
          void approve()
        }
      }}
      aria-label={isCommand ? 'Approve command' : isDevice ? 'Approve device step' : isEach ? 'Approve the copies' : plan ? 'Approve pull request' : 'Approval required'}>
      <GatePanelHead
        icon={isCommand ? 'terminal' : isDevice ? 'phone' : isEach ? 'layers' : plan ? 'branch' : 'pause'}
        title={isCommand ? 'This step runs a shell command' : isDevice ? 'This step starts a device and runs your project’s code on it' : isEach ? 'This step runs its steps once for each item' : plan ? 'This step opens a pull request' : gate === 'before' ? 'Step will run with this prompt' : 'Review the output'}>
        {isCommand || isDevice
          ? 'Nothing runs until you approve. Stop run ends the run.'
          : plan
            ? `Nothing is committed, pushed or opened until you approve. Stop run ends the run${canRetry ? '; Try again with feedback asks the model again' : ''}.`
            : gate === 'before'
              ? isEach
                ? 'Each copy calls the model like a run of its own. Nothing starts until you approve; Stop run ends the run.'
                : 'Approve to call the model, or stop the run.'
              : 'Read it, then approve it, edit it, or ask for another attempt. Your edits replace the output passed to the next step.'}
      </GatePanelHead>

      {untrustedSkills.length > 0 ? (
        <div className="callout callout--warning" role="note">
          <Icon name="alert" size={16} />
          <div className="callout__body">
            <div className="callout__title">This step uses skills you have not trusted</div>
            {untrustedSkills.map((k) => `${k.name} (${k.source}, fingerprint ${k.sha256.slice(0, 12)})`).join(', ')}. Their text is added to the model's instructions. Approving uses them this once; review and trust the exact content in the step's skill picker (Steps tab) or Settings → Skills to stop being asked. Nothing in a skill is run.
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
        <>
          <KeyValue
            items={[
              { label: 'Command', value: <CodeBlock empty="(empty command)">{step.command ? `$ ${step.command}` : ''}</CodeBlock> },
              {
                label: 'Working directory',
                value: projectPath ? <code>{projectPath}</code> : <span className="approval__missing">No project folder is set, so this command cannot run.</span>
              }
            ]}
          />
          <p className="faint">Run with <code>sh -c</code>. It is not templated: model output can never change this text.</p>
        </>
      ) : gate === 'before' ? (
        <CodeBlock label="Prompt" copy empty="(prompt not available)">{step.prompt ?? ''}</CodeBlock>
      ) : (
        <>
          {plan ? (
            <PullRequestPlanView plan={plan} />
          ) : (
            <div className="approval__output">
              <div className="approval__output-head">
                <Segmented<'preview' | 'edit'>
                  size="sm"
                  label="Output view"
                  value={editing ? 'edit' : 'preview'}
                  options={[
                    { value: 'preview', label: 'Preview' },
                    { value: 'edit', label: 'Edit' }
                  ]}
                  onChange={(v) => setEditing(v === 'edit')}
                />
              </div>
              {editing ? (
                <textarea
                  className="input input--mono approval__edit"
                  aria-label="Step output"
                  rows={12}
                  value={edited}
                  onChange={(e) => setEdited(e.target.value)}
                />
              ) : (
                <div className="approval__rendered" role="region" aria-label="Step output">
                  <Markdown source={edited} />
                </div>
              )}
            </div>
          )}
          {canRetry ? (
            <Field label="Feedback (used when you try again)">
              {(id) => (
                <>
                  <textarea
                    id={id}
                    className="input approval__feedback"
                    rows={3}
                    value={reason}
                    placeholder="What should change? The model sees this together with its previous answer."
                    onChange={(e) => setReason(e.target.value)}
                  />
                  <p className="field__hint">
                    {retries > 0 ? `${retryLabel(retries)} so far. ` : ''}
                    {retriesLeft > 0 ? `${pluralize(retriesLeft, 'retry', 'retries')} left for this step.` : 'No retries left for this step; rejecting now stops the run.'}
                  </p>
                </>
              )}
            </Field>
          ) : null}
        </>
      )}

      {gate === 'before' && rejecting ? (
        <input
          className="input"
          aria-label="Reason for stopping (optional)"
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
        {gate === 'after' ? (
          <Button variant="danger" icon="x" loading={busy === 'reject'} disabled={busy !== undefined && busy !== 'reject'} onClick={() => void stopRun()} title="Stops the run; you can resume it later">
            Stop run
          </Button>
        ) : rejecting ? (
          <Button variant="danger" icon="x" loading={busy === 'reject'} disabled={busy === 'approve'} onClick={() => void reject()}>Stop run</Button>
        ) : (
          <Button variant="danger" icon="x" disabled={busy !== undefined} onClick={() => setRejecting(true)}>Stop run…</Button>
        )}
        {changed ? <span className="faint">Output edited</span> : null}
        <span className="spacer" />
        {gate === 'after' ? (
          <>
            {canRetry ? (
            <Button
              icon="refresh"
              loading={busy === 'retry'}
              disabled={(busy !== undefined && busy !== 'retry') || retriesLeft <= 0}
              onClick={() => void retry()}
              title={retriesLeft <= 0 ? 'Retry limit reached' : 'Re-run this step with your feedback'}
            >
              Try again with feedback
            </Button>
            ) : null}
            <Button variant="primary" icon="check" loading={busy === 'approve'} disabled={busy !== undefined && busy !== 'approve'} onClick={() => void approve()}>
              {plan ? (plan.commit ? 'Commit, push & open PR' : 'Push & open PR') : changed ? 'Approve edited output' : 'Approve'}
            </Button>
          </>
        ) : rejecting ? (
          <>
            <Button variant="ghost" onClick={() => setRejecting(false)} disabled={busy !== undefined}>Back</Button>
          </>
        ) : (
          <>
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
    </Card>
  )
}
