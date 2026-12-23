import { useState } from 'react'
import type { StepRun } from '@shared/domain'
import { Button } from '@/components/Button'
import { Callout } from '@/components/Callout'
import { Field, TextArea, TextInput } from '@/components/Fields'
import { Icon } from '@/components/Icon'
import { Gate } from './Gate'
import { useGateAnswer } from './gateAnswer'

/** The app caps what a tool asked at this length and marks the cut with "…" (`MAX_ASK_TEXT` in the core): then this is not all of it. */
const CAPPED_AT = 2000

interface Props {
  runId: string
  step: StepRun
  /** The folder the tool runs in. */
  projectPath?: string
}

/**
 * A CLI provider paused this step to ask whether it may run something (ADR-0034), or the agent asks the person a question. Allow
 * lets it carry on with that call; Deny tells it no and the step carries on without it. The text is the model's own, shown whole,
 * and only a click on a button answers.
 */
export function ToolRequestPanel({ runId, step, projectPath }: Props) {
  const ask = step.pendingCommand
  const isShell = ask?.tool === 'Bash'
  const isQuestion = ask?.tool === 'ask'
  const [reason, setReason] = useState('')
  const [answer, setAnswer] = useState('')
  const { busy, error, send } = useGateAnswer<'allow' | 'always' | 'deny'>(runId, step.path)
  const who = step.providerName ?? 'The model'
  const deny = (): void => void send('deny', { action: 'reject', ...(reason.trim() ? { reason: reason.trim() } : {}) })
  // A command that cannot be read cannot be allowed.
  const cut = !!ask && ask.text.length > CAPPED_AT && ask.text.endsWith('…')
  const unreadable = !ask || (isShell && !ask.text.trim())

  return (
    <Gate
      label={isQuestion ? 'Question from the agent' : isShell ? 'Approve command' : 'Approve tool use'}
      icon={isQuestion ? 'help' : 'terminal'}
      title={isQuestion ? `${who} asks you a question` : isShell ? `${who} wants to run a command` : `${who} wants to use ${ask?.tool ?? 'a tool'}`}
      note={isQuestion ? 'The step waits until you answer or decline. Neither stops the run.' : 'Allow lets it go on. Deny tells it no, and it goes on without. Neither stops the run.'}
      busy={busy !== undefined}
      error={error}
      actions={
        <>
          <Button loading={busy === 'deny'} disabled={busy !== undefined && busy !== 'deny'} onClick={deny}>
            {isQuestion ? 'Decline' : 'Deny'}
          </Button>
          <span className="spacer" />
          {ask?.canAlways && !isQuestion ? (
            <Button loading={busy === 'always'} disabled={unreadable || (busy !== undefined && busy !== 'always')} onClick={() => void send('always', { action: 'approve', always: true })}>
              Always allow this (this run)
            </Button>
          ) : null}
          <Button
            variant="primary"
            loading={busy === 'allow'}
            disabled={unreadable || (busy !== undefined && busy !== 'allow') || (isQuestion && !answer.trim())}
            onClick={() => void send('allow', { action: 'approve', ...(isQuestion ? { editedOutput: answer } : {}) })}
          >
            {isQuestion ? 'Send answer' : 'Allow'}
          </Button>
        </>
      }
    >
      <pre className={isQuestion ? 'approval__text' : 'approval__command-text'} role="region" tabIndex={0} aria-label={isQuestion ? 'What it asks' : isShell ? 'Command it wants to run' : 'What it wants to do'}>
        {isShell ? <span aria-hidden="true">$ </span> : null}
        {ask?.text || '(nothing shown)'}
      </pre>
      {cut ? (
        <Callout tone="warning" role="note" icon={<Icon name="alert" size={16} />} title="This is only the beginning">
          The text is longer than {CAPPED_AT} characters and the rest is not shown here. Deny it, and ask for a shorter one, if you cannot tell what it does.
        </Callout>
      ) : null}
      {isQuestion ? null : (
        <p className="approval__note">
          {projectPath ? <>Runs in <code>{projectPath}</code>. </> : null}
          The model wrote this text, not you or Forgeloop. Read it before you allow it.
        </p>
      )}
      {isQuestion ? (
        <Field label="Your answer">
          {(id) => <TextArea id={id} rows={3} value={answer} disabled={busy !== undefined} onChange={(e) => setAnswer(e.target.value)} />}
        </Field>
      ) : null}
      <Field label={isQuestion ? 'If you decline, tell it why (optional)' : 'If you deny, tell it why (optional)'}>
        {(id) => <TextInput id={id} value={reason} disabled={busy !== undefined} onChange={(e) => setReason(e.target.value)} />}
      </Field>
    </Gate>
  )
}
