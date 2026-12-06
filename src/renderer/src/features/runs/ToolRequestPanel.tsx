import { useState } from 'react'
import type { StepRun } from '@shared/domain'
import { api } from '@/api'
import { Button } from '@/components/Button'
import { Icon } from '@/components/Icon'
import { errorMessage } from '@/lib/errors'
import { toast } from '@/state/toasts'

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
  const who = step.providerName ?? 'The model'

  const send = async (kind: Busy): Promise<void> => {
    setBusy(kind)
    try {
      await api.runs.resolveApproval(
        runId,
        step.path,
        kind === 'allow' ? { action: 'approve' } : kind === 'always' ? { action: 'approve', always: true } : { action: 'reject', ...(reason.trim() ? { reason: reason.trim() } : {}) }
      )
    } catch (error) {
      toast.error(kind !== 'deny' ? 'Could not allow it' : 'Could not deny it', errorMessage(error))
      setBusy(undefined)
    }
  }

  return (
    <section className="approval" aria-label={isShell ? 'Approve command' : 'Approve tool use'}>
      <div className="approval__head">
        <Icon name="terminal" size={16} />
        <strong>{isShell ? `${who} wants to run a command` : `${who} wants to use ${ask?.tool ?? 'a tool'}`}</strong>
        <span className="muted">The step is paused. Allow lets it carry on; Deny tells it no and it carries on without. Neither stops the run.</span>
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

      <input
        className="input"
        aria-label="Reason for denying (optional); the model is told"
        placeholder="Reason for denying (optional): the model is told"
        value={reason}
        disabled={busy !== undefined}
        onChange={(e) => setReason(e.target.value)}
      />

      <div className="approval__actions">
        <span className="spacer" />
        <Button variant="danger" icon="x" loading={busy === 'deny'} disabled={busy !== undefined && busy !== 'deny'} onClick={() => void send('deny')}>
          Deny
        </Button>
        {ask?.canAlways ? (
          <Button variant="secondary" icon="check" loading={busy === 'always'} disabled={busy !== undefined && busy !== 'always'} onClick={() => void send('always')}>
            Always allow this (this run)
          </Button>
        ) : null}
        <Button variant="primary" icon="check" loading={busy === 'allow'} disabled={(busy !== undefined && busy !== 'allow') || !ask} onClick={() => void send('allow')}>
          Allow
        </Button>
      </div>
    </section>
  )
}
