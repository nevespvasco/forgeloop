import { useState, type ReactNode } from 'react'
import type { ApprovalDecision } from '@shared/api'
import type { StepRun } from '@shared/domain'
import { Button } from '@/components/Button'
import { Callout } from '@/components/Callout'
import { Field, TextArea } from '@/components/Fields'
import { Icon, type IconName } from '@/components/Icon'
import { Markdown } from '@/components/Markdown'
import type { ApprovalGate } from '@/lib/runReducer'
import { MAX_STEP_RETRIES } from '@/lib/runs'
import { confirm } from '@/state/confirm'
import { Gate } from './Gate'
import { useGateAnswer } from './gateAnswer'
import { PullRequestPlanView } from './PullRequestPlanView'
import { StopRunButton } from './StopRunButton'

interface Props {
  runId: string
  step: StepRun
  gate: ApprovalGate
  /** The folder command and device steps work in. */
  projectPath?: string
}

interface Ask {
  label: string
  icon: IconName
  title: string
  note: string
  approve: string
  /** Set when what would run cannot be shown or cannot work: then it cannot be approved. */
  blocked?: string
  /** It runs something or writes outside the app: only a click approves it, never a shortcut. */
  clickOnly?: boolean
  body: ReactNode
}

const Prompt = ({ text, label }: { text: string | undefined; label: string }) => (
  <pre className="approval__text" role="region" tabIndex={0} aria-label={label}>{text ?? '(not available)'}</pre>
)

/** What a step asks before it runs. Whatever will run is written out, whole. */
function askBefore(step: StepRun, projectPath: string | undefined): Ask {
  switch (step.kind) {
    case 'command':
      return {
        label: 'Approve command',
        icon: 'terminal',
        title: 'This step runs a shell command',
        note: 'Nothing runs until you press Run command.',
        approve: 'Run command',
        clickOnly: true,
        ...(!projectPath ? { blocked: 'No project folder is set, so this command cannot run.' } : !step.command?.trim() ? { blocked: 'The command is empty, so there is nothing to run.' } : {}),
        body: (
          <>
            <pre className="approval__command-text" role="region" tabIndex={0} aria-label="Command to run">
              <span aria-hidden="true">$ </span>
              {step.command || '(empty command)'}
            </pre>
            <p className="approval__note">
              {projectPath ? <>Runs in <code>{projectPath}</code> with <code>sh -c</code>. </> : null}
              The text is exactly what the step says: a model cannot change it.
            </p>
          </>
        )
      }
    case 'device': {
      const lines = (step.prompt ?? '').split('\n').filter(Boolean)
      return {
        label: 'Approve device step',
        icon: 'phone',
        title: 'This step starts a device and runs your project’s code on it',
        note: 'Nothing runs until you approve.',
        approve: 'Approve & run',
        clickOnly: true,
        ...(lines.length === 0 ? { blocked: 'What this step will do could not be shown, so it cannot be approved.' } : {}),
        body: (
          <>
            <ol className="approval__steps" aria-label="What this step will do">
              {lines.map((line, i) => <li key={`${i}:${line}`}>{line}</li>)}
            </ol>
            <p className="approval__note">Runs from {projectPath ? <code>{projectPath}</code> : 'no project folder'}.</p>
          </>
        )
      }
    }
    case 'quality':
      return {
        label: 'Approve code quality scan',
        icon: 'eye',
        title: 'This step scans your project for code quality problems',
        note: 'Nothing runs until you approve.',
        approve: 'Approve & run',
        clickOnly: true,
        body: <Prompt text={step.prompt} label="What this step will do" />
      }
    case 'for-each':
      return {
        label: 'Approve the copies',
        icon: 'layers',
        title: 'This step runs its steps once for each item',
        note: 'Every copy calls the model and costs like a run of its own. Nothing starts until you approve.',
        approve: 'Approve & run',
        body: <Prompt text={step.prompt} label="Items" />
      }
    default:
      return {
        label: 'Approval required',
        icon: 'pause',
        title: 'Send these instructions to the model?',
        note: 'The model is not called until you approve.',
        approve: 'Approve & run',
        body: <Prompt text={step.prompt} label="Instructions for the model" />
      }
  }
}

/** Skills whose text nobody has trusted yet: said before the step runs, whichever way it is approved. */
function UntrustedSkills({ step }: { step: StepRun }) {
  const skills = (step.skills ?? []).filter((k) => !k.trusted)
  if (skills.length === 0) return null
  return (
    <Callout tone="warning" role="note" icon={<Icon name="alert" size={16} />} title="This step uses skills you have not trusted">
      {skills.map((k) => `${k.name} (${k.source}, fingerprint ${k.sha256.slice(0, 12)})`).join(', ')}. Their text is added to the model’s instructions. Approving
      uses them this once. To stop being asked, read and trust them in Settings → Skills. Nothing in a skill is run.
    </Callout>
  )
}

/** A step that waits for a yes: before it runs, or after it, on what it wrote. */
export function ApprovalPanel({ runId, step, gate, projectPath }: Props) {
  const [edited, setEdited] = useState(step.output)
  const [editing, setEditing] = useState(false)
  const [feedback, setFeedback] = useState('')
  const { busy, error, send } = useGateAnswer<'approve' | 'reject' | 'retry'>(runId, step.path)

  const isPullRequest = step.kind === 'pull-request' && gate !== 'before'
  const plan = isPullRequest ? step.pullRequest?.plan : undefined
  // Only a pull request a model wrote can be asked again; a template would give the same text.
  const canRetry = gate !== 'before' && (!isPullRequest || !!step.providerId)
  const changed = !isPullRequest && gate === 'after' && edited !== step.output
  const retriesLeft = Math.max(0, MAX_STEP_RETRIES - (step.retries ?? 0))
  const text = feedback.trim()
  // A gate with choices (ADR-0145): the person picks one; there is no plain Approve.
  const choices = step.choices?.length ? step.choices : undefined

  const ask: Ask =
    gate === 'before'
      ? askBefore(step, projectPath)
      : isPullRequest
        ? {
            label: 'Approve pull request',
            icon: 'branch',
            title: 'This step opens a pull request',
            note: 'Nothing is committed, pushed or opened until you approve.',
            approve: plan?.commit ? 'Commit, push & open PR' : 'Push & open PR',
            clickOnly: true,
            ...(plan ? {} : { blocked: 'The plan for this pull request could not be shown, so it cannot be approved.' }),
            body: plan ? <PullRequestPlanView plan={plan} /> : null
          }
        : {
            label: 'Approval required',
            icon: 'eye',
            title: 'Review what this step wrote',
            note: choices ? 'Your answer decides how the run goes on.' : 'The next step gets this text.',
            approve: changed ? 'Approve edited output' : 'Approve',
            body: (
              <div className="approval__output">
                {editing ? (
                  <TextArea mono className="approval__edit" aria-label="Step output" rows={12} value={edited} onChange={(e) => setEdited(e.target.value)} />
                ) : (
                  <div className="approval__rendered" role="region" tabIndex={0} aria-label="Step output"><Markdown source={edited} /></div>
                )}
                <div className="approval__output-foot">
                  <Button size="sm" variant="ghost" icon={editing ? 'eye' : 'edit'} aria-pressed={editing} onClick={() => setEditing((v) => !v)}>
                    {editing ? 'Show formatted' : 'Edit the text'}
                  </Button>
                  {changed ? <span className="muted">Your edited text is what goes on.</span> : null}
                </div>
              </div>
            )
          }

  const approve = async (choice?: string): Promise<void> => {
    if (ask.blocked || (choices && choice === undefined)) return
    // Feedback only reaches the model through "Try again"; approving with it typed would quietly throw it away.
    if (canRetry && text) {
      const ok = await confirm({
        title: 'Approve without using your feedback?',
        message: 'You wrote feedback, but it is only used when you choose "Try again with feedback". Approving ignores it.',
        confirmLabel: 'Approve anyway'
      })
      if (!ok) return
    }
    const decision: ApprovalDecision = { action: 'approve', ...(changed ? { editedOutput: edited } : {}), ...(choice !== undefined ? { choice } : {}) }
    await send('approve', decision)
  }

  return (
    <Gate
      label={ask.label}
      icon={ask.icon}
      title={choices && gate === 'before' ? 'Choose how the run goes on' : ask.title}
      note={ask.note}
      busy={busy !== undefined}
      error={error}
      onModEnter={ask.clickOnly || choices ? undefined : () => void approve()}
      actions={
        <>
          <StopRunButton
            askReason
            reason={feedback}
            loading={busy === 'reject'}
            disabled={busy !== undefined && busy !== 'reject'}
            onStop={(reason) => send('reject', { action: 'reject', ...(reason ? { reason } : {}) })}
          />
          <span className="spacer" />
          {canRetry ? (
            <Button icon="refresh" loading={busy === 'retry'} disabled={(busy !== undefined && busy !== 'retry') || retriesLeft === 0} onClick={() => void send('retry', { action: 'reject', retry: true, ...(text ? { reason: text } : {}) })}>
              {text ? 'Try again with feedback' : 'Try again'}
            </Button>
          ) : null}
          {choices ? (
            <div className="approval__choices" role="group" aria-label="Choose an answer">
              {choices.map((c, i) => (
                <Button key={c.value} variant={i === choices.length - 1 ? 'primary' : 'secondary'} disabled={busy !== undefined || ask.blocked !== undefined} onClick={() => void approve(c.value)}>{c.label}</Button>
              ))}
            </div>
          ) : (
            <Button variant="primary" loading={busy === 'approve'} disabled={ask.blocked !== undefined || (busy !== undefined && busy !== 'approve')} onClick={() => void approve()}>
              {ask.approve}
            </Button>
          )}
        </>
      }
    >
      {gate === 'before' ? <UntrustedSkills step={step} /> : null}
      {ask.body}
      {ask.blocked ? <p className="approval__missing" role="alert">{ask.blocked}</p> : null}
      {canRetry ? (
        <Field
          label="Something to change? (optional)"
          hint={retriesLeft > 0 ? `Used when you try again: the model sees it with its previous answer. ${retriesLeft} ${retriesLeft === 1 ? 'try' : 'tries'} left.` : 'This step has no tries left. Approve it, or stop the run.'}
        >
          {(id) => <TextArea id={id} rows={2} value={feedback} disabled={busy !== undefined} onChange={(e) => setFeedback(e.target.value)} />}
        </Field>
      ) : null}
    </Gate>
  )
}
