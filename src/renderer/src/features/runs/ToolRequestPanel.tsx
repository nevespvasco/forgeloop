import { useState } from 'react'
import { PermissionRequest, ScrollArea } from 'aifactory-ui'
import type { StepRun } from '@shared/domain'
import { api } from '@/api'
import { Button } from '@/components/Button'
import { Icon } from '@/components/Icon'
import { errorMessage } from '@/lib/errors'
import { toast } from '@/state/toasts'
import { toKitPermission } from '@/kit/permission'
import { TextArea, TextInput } from '@/components/Fields'

interface Props {
  runId: string
  step: StepRun
  /** The factory's project folder: where the tool runs. */
  projectPath?: string
}

type Busy = 'allow' | 'always' | 'deny'

/**
 * A CLI provider paused this step to ask whether it may run something (ADR-0034). Allow lets it carry on with that call;
 * Deny tells it no and the step carries on without it: it does not stop the run. The text is the model's own.
 */
export function ToolRequestPanel({ runId, step, projectPath }: Props) {
  const ask = step.pendingCommand
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState<Busy>()
  const isShell = ask?.tool === 'Bash'
  const isQuestion = ask?.tool === 'ask'
  const [answer, setAnswer] = useState('')
  const who = step.providerName ?? 'The model'

  const send = async (kind: Busy): Promise<void> => {
    setBusy(kind)
    try {
      await api.runs.resolveApproval(
        runId,
        step.path,
        kind === 'allow' ? { action: 'approve', ...(isQuestion ? { editedOutput: answer } : {}) } : kind === 'always' ? { action: 'approve', always: true } : { action: 'reject', ...(reason.trim() ? { reason: reason.trim() } : {}) }
      )
    } catch (error) {
      toast.error(kind !== 'deny' ? 'Could not allow it' : 'Could not deny it', errorMessage(error))
      setBusy(undefined)
    }
  }

  // A request to run a command or use a tool is the kit's permission prompt. The agent's own question needs a typed answer, so it
  // keeps the panel below.
  if (ask && !isQuestion) {
    const p = toKitPermission(ask, projectPath)
    return (
      <PermissionRequest
        className="approval approval--kit"
        aria-label={isShell ? 'Approve command' : 'Approve tool use'}
        agent={{ name: who, icon: <Icon name="sparkles" size={16} /> }}
        action={p.action}
        target={{ icon: <Icon name="terminal" size={14} />, label: p.target }}
        reason={p.reason}
        detailsTitle={p.detailsTitle}
        details={p.details.map((d) => ({ id: d.id, icon: <Icon name={d.id === 'cwd' ? 'folder' : 'terminal'} size={14} />, label: d.id === 'cwd' ? <span className="mono">{d.text}</span> : <ScrollArea type="auto" maxHeight="40vh" aria-label={isShell ? 'Command it wants to run' : 'What it wants to do'}><span className="mono block whitespace-pre-wrap break-words">{d.text}</span></ScrollArea> }))}
        detailsMore={ask.text.length > 1000 || ask.text.split('\n').length > 10 ? `${ask.text.length.toLocaleString()} characters. Scroll to read all of it.` : undefined}
        scopes={p.scopes}
        animateIn={false}
        onAllow={(scope) => void send(scope.value === 'always' ? 'always' : 'allow')}
        onDeny={() => void send('deny')}
      />
    )
  }

  return (
    <section className="approval" aria-label={isQuestion ? 'Question from the agent' : isShell ? 'Approve command' : 'Approve tool use'}>
      <div className="approval__head">
        <Icon name="terminal" size={16} />
        <strong>{isQuestion ? `${who} has a question` : isShell ? `${who} wants to run a command` : `${who} wants to use ${ask?.tool ?? 'a tool'}`}</strong>
        <span className="muted">{isQuestion ? 'The step is paused until you answer or decline.' : 'The step is paused. Allow lets it carry on; Deny tells it no and it carries on without. Neither stops the run.'}</span>
      </div>

      <dl className="approval__command">
        <div>
          <dt>{isShell ? 'Command' : 'Request'}</dt>
          <dd>
            <pre className="approval__command-text" tabIndex={0} aria-label={isShell ? 'Command it wants to run' : 'What it wants to do'}>
              {isShell ? <span aria-hidden="true">$ </span> : null}
              {ask?.text || '(nothing shown)'}
            </pre>
          </dd>
        </div>
        {projectPath ? (
          <div>
            <dt>Working directory</dt>
            <dd>
              <code>{projectPath}</code>
            </dd>
          </div>
        ) : null}
        <p className="faint">This text was written by the model, not by you or Forgeloop. Read it before you allow it.</p>
      </dl>

      {isQuestion ? (
        <TextArea  rows={3} aria-label="Your answer" placeholder="Your answer" value={answer} disabled={busy !== undefined} onChange={(e) => setAnswer(e.target.value)} />
      ) : null}
      <TextInput
        
        aria-label="Reason for denying (optional); the model is told"
        placeholder="Reason for denying (optional): the model is told"
        value={reason}
        disabled={busy !== undefined}
        onChange={(e) => setReason(e.target.value)}
      />

      <div className="approval__actions">
        <span className="spacer" />
        <Button variant="secondary" icon="x" loading={busy === 'deny'} disabled={busy !== undefined && busy !== 'deny'} onClick={() => void send('deny')}>
          {isQuestion ? 'Decline' : 'Deny'}
        </Button>
        {ask?.canAlways ? (
          <Button variant="secondary" icon="check" loading={busy === 'always'} disabled={busy !== undefined && busy !== 'always'} onClick={() => void send('always')}>
            Always allow this (this run)
          </Button>
        ) : null}
        <Button variant="primary" icon="check" loading={busy === 'allow'} disabled={(busy !== undefined && busy !== 'allow') || !ask || (isQuestion && !answer.trim())} onClick={() => void send('allow')}>
          {isQuestion ? 'Answer' : 'Allow'}
        </Button>
      </div>
    </section>
  )
}
