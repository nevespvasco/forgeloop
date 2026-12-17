import { useState } from 'react'
import { ApprovalCard } from 'aifactory-ui'
import { Callout } from '@/components/Callout'
import type { StepRun } from '@shared/domain'
import { api } from '@/api'
import { Button } from '@/components/Button'
import { Icon } from '@/components/Icon'
import { Markdown } from '@/components/Markdown'
import { PullRequestPlanView } from './PullRequestPlanView'
import { errorMessage } from '@/lib/errors'
import type { ApprovalGate } from '@/lib/runReducer'
import { MAX_STEP_RETRIES, retryLabel } from '@/lib/runs'
import { confirm } from '@/state/confirm'
import { toast } from '@/state/toasts'
import { TextArea } from '@/components/Fields'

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
  const [busy, setBusy] = useState<Busy>()
  const [editing, setEditing] = useState(false)
  const isCommand = step.kind === 'command' && gate === 'before'
  const isDevice = step.kind === 'device' && gate === 'before'
  // A for-each step asks before its copies start (ADR-0072): the "prompt" is the list of items.
  const isEach = step.kind === 'for-each'
  // A pull request is shown as the plan core worked out. What is written is that plan, so there is no text to edit here.
  const plan = step.kind === 'pull-request' && gate === 'after' ? step.pullRequest?.plan : undefined
  // Only a pull request a model wrote can be asked again; templates would give the same text.
  const canRetry = gate !== 'before' && (!plan || !!step.providerId)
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

  // A gate with choices (ADR-0145): the person picks one; there is no plain Approve.
  const choices = step.choices
  const approve = async (choice?: string): Promise<void> => {
    if (choices && choice === undefined) return
    // Feedback only reaches the model through "Try again"; approving with it typed would quietly throw it away.
    if (gate === 'after' && !plan && reason.trim()) {
      const ok = await confirm({
        title: 'Approve without using your feedback?',
        message: 'You wrote feedback, but it is only used when you choose "Try again with feedback". Approving ignores it.',
        confirmLabel: 'Approve anyway'
      })
      if (!ok) return
    }
    await send('approve', { action: 'approve', ...(changed ? { editedOutput: edited } : {}), ...(choice !== undefined ? { choice } : {}) })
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

  // Before a step runs (its command, its device, its copies or its prompt) the question is only "go ahead?": the kit's approval card.
  // Reading the output and editing it or asking again, after a step, needs more than that and keeps the panel below.
  if (gate === 'before' && !choices) {
    const title = isCommand ? 'This step runs a shell command' : isDevice ? 'This step starts a device and runs your project’s code on it' : isEach ? 'This step runs its steps once for each item' : 'Step will run with this prompt'
    const description = isCommand || isDevice
      ? 'Nothing runs until you approve. Stop run ends the run.'
      : isEach
        ? 'Each copy calls the model like a run of its own. Nothing starts until you approve; Stop run ends the run.'
        : 'Approve to call the model, or stop the run.'
    const details = isCommand
      ? [
          { label: 'Command', value: <pre className="approval__command-text" tabIndex={0} aria-label="Command to run"><span aria-hidden="true">$ </span>{step.command || '(empty command)'}</pre> },
          { label: 'Working directory', value: projectPath ? <code>{projectPath}</code> : <span className="approval__missing">No project folder is set, so this command cannot run.</span> },
          { label: 'How', value: <span className="faint">Run with <code>sh -c</code>. It is not templated: model output can never change this text.</span> }
        ]
      : isDevice
        ? [
            { label: 'What it will do', value: <ol aria-label="What this step will do">{(step.prompt ?? '').split('\n').filter(Boolean).map((line) => <li key={line}>{line}</li>)}</ol> },
            { label: 'Run from', value: <code>{projectPath ?? 'no project folder'}</code> }
          ]
        : [{ label: isEach ? 'Items' : 'Prompt', value: <pre className="approval__prompt" tabIndex={0} aria-label="Rendered prompt">{step.prompt ?? '(prompt not available)'}</pre> }]
    return (
      <div
        className="approval-kit"
        data-approval-panel
        aria-busy={busy !== undefined || undefined}
        aria-label={isCommand ? 'Approve command' : isDevice ? 'Approve device step' : isEach ? 'Approve the copies' : 'Approval required'}
        onKeyDown={(e) => {
          // Ctrl/Cmd+Enter approves what is on screen, except a command or device step, which only a click starts.
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !isCommand && !isDevice && busy === undefined) {
            e.preventDefault()
            void approve()
          }
        }}
      >
        {untrustedSkills.length > 0 ? (
          <Callout tone="warning" role="note" icon={<Icon name="alert" size={16} />} title="This step uses skills you have not trusted">
{untrustedSkills.map((k) => `${k.name} (${k.source}, fingerprint ${k.sha256.slice(0, 12)})`).join(', ')}. Their text is added to the model's instructions. Approving uses them this once; review and trust the exact content in the step's skill picker (Steps tab) or Settings → Skills to stop being asked. Nothing in a skill is run.
            
</Callout>
        ) : null}
        <ApprovalCard
          className="approval-kit__card"
          title={title}
          description={description}
          icon={<Icon name={isCommand ? 'terminal' : isDevice ? 'phone' : isEach ? 'layers' : 'pause'} size={18} />}
          risk={isCommand || isDevice ? 'medium' : 'low'}
          details={details}
          alwaysAllowLabel={null}
          shortcuts={false}
          disabled={busy !== undefined || (isCommand && !projectPath)}
          labels={{ approve: isCommand ? 'Run command' : 'Approve & run', deny: 'Stop run' }}
          onApprove={() => approve()}
          onDeny={() => void reject()}
        />
      </div>
    )
  }

  return (
    <section
      className="approval"
      data-approval-panel
      aria-busy={busy !== undefined || undefined}
      onKeyDown={(e) => {
        // Ctrl/Cmd+Enter approves what is on screen; a choice is always a click.
        if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && busy === undefined && !choices) {
          e.preventDefault()
          void approve()
        }
      }}
      aria-label={plan ? 'Approve pull request' : 'Approval required'}>
      <div className="approval__head">
        <Icon name={plan ? 'branch' : 'pause'} size={16} />
        <strong>{plan ? 'This step opens a pull request' : choices ? 'Choose how the run goes on' : 'Review the output'}</strong>
        <span className="muted">
          {plan
            ? `Nothing is committed, pushed or opened until you approve. Stop run ends the run${canRetry ? '; Try again with feedback asks the model again' : ''}.`
            : gate === 'before'
              ? 'Read what the model will be asked, then choose how the run goes on.'
              : 'Read it, then approve it, edit it, or ask for another attempt. Your edits replace the output passed to the next step.'}
        </span>
      </div>

      {plan ? (
        <PullRequestPlanView plan={plan} />
      ) : gate === 'before' ? (
        // A model step that asks for a choice before it runs (ADR-0145): what it will be asked.
        <pre className="approval__prompt" tabIndex={0} aria-label="Rendered prompt">{step.prompt ?? '(prompt not available)'}</pre>
      ) : (
        <div className="approval__output">
          <div className="approval__output-head">
            <button type="button" className="link-button" onClick={() => setEditing((v) => !v)} aria-pressed={editing}>
              {editing ? 'Show formatted output' : 'Edit output'}
            </button>
          </div>
          {editing ? (
            <TextArea mono className="approval__edit" aria-label="Step output" rows={12} value={edited} onChange={(e) => setEdited(e.target.value)} />
          ) : (
            <div className="approval__rendered" role="region" aria-label="Step output">
              <Markdown source={edited} />
            </div>
          )}
        </div>
      )}
      {canRetry ? (
        <div className="field">
          <label className="field__label" htmlFor={`feedback-${step.path}`}>Feedback (used when you try again)</label>
          <TextArea
            id={`feedback-${step.path}`}
            className="approval__feedback"
            rows={3}
            value={reason}
            placeholder="What should change? The model sees this together with its previous answer."
            onChange={(e) => setReason(e.target.value)}
          />
          <p className="field__hint">
            {retries > 0 ? `${retryLabel(retries)} so far. ` : ''}
            {retriesLeft > 0 ? `${retriesLeft} retr${retriesLeft === 1 ? 'y' : 'ies'} left for this step.` : 'No retries left for this step; rejecting now stops the run.'}
          </p>
        </div>
      ) : null}

      <div className="approval__actions">
        <Button variant="danger" icon="x" loading={busy === 'reject'} disabled={busy !== undefined && busy !== 'reject'} onClick={() => void stopRun()} title="Stops the run; you can resume it later">
          Stop run
        </Button>
        {changed ? <span className="faint">Output edited</span> : null}
        <span className="spacer" />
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
        {choices ? (
          <div className="approval__choices" role="group" aria-label="Choose an answer">
            {choices.map((c, i) => (
              <Button key={c.value} variant={i === choices.length - 1 ? 'primary' : undefined} loading={busy === 'approve'} disabled={busy !== undefined} onClick={() => void approve(c.value)}>
                {c.label}
              </Button>
            ))}
          </div>
        ) : (
          <Button variant="primary" icon="check" loading={busy === 'approve'} disabled={busy !== undefined && busy !== 'approve'} onClick={() => void approve()}>
            {plan ? (plan.commit ? 'Commit, push & open PR' : 'Push & open PR') : changed ? 'Approve edited output' : 'Approve'}
          </Button>
        )}
      </div>
    </section>
  )
}
