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
}

type Busy = 'yes' | 'no'

/**
 * The AI was not sure, or could not answer, about a judged condition (ADR-0066). For a step, *Run it* approves and *Skip it*
 * rejects; for a loop, *Stop the loop* approves and *Keep going* rejects. Neither choice stops the run.
 */
export function ConditionPanel({ runId, step }: Props) {
  const isLoop = step.kind === 'loop'
  const [busy, setBusy] = useState<Busy>()
  const send = async (kind: Busy): Promise<void> => {
    setBusy(kind)
    try {
      await api.runs.resolveApproval(runId, step.path, kind === 'yes' ? { action: 'approve' } : { action: 'reject' })
    } catch (error) {
      toast.error('Could not send your answer', errorMessage(error))
      setBusy(undefined)
    }
  }
  return (
    <section className="approval" aria-label="Decide a condition">
      <div className="approval__head">
        <Icon name="diamond" size={16} />
        <strong>{isLoop ? 'The AI is not sure the loop is done' : 'The AI is not sure this step should run'}</strong>
        <span className="muted">The run is paused until you decide. Neither choice stops the run.</span>
      </div>
      <pre className="approval__command-text" role="region" tabIndex={0} aria-label="What the AI was asked">
        {step.pendingCommand?.text || '(nothing shown)'}
      </pre>
      <div className="approval__actions">
        <span className="spacer" />
        <Button loading={busy === 'no'} disabled={busy === 'yes'} onClick={() => void send('no')}>
          {isLoop ? 'Keep going' : 'Skip the step'}
        </Button>
        <Button variant="primary" loading={busy === 'yes'} disabled={busy === 'no'} onClick={() => void send('yes')}>
          {isLoop ? 'Stop the loop' : 'Run the step'}
        </Button>
      </div>
    </section>
  )
}
