import type { StepRun } from '@shared/domain'
import { Button } from '@/components/Button'
import { Gate } from './Gate'
import { useGateAnswer } from './gateAnswer'

/**
 * The AI was not sure, or could not answer, about a judged condition (ADR-0066). For a step, *Run the step* approves and *Skip the
 * step* rejects; for a loop, *Finish the loop* approves and *Do another round* rejects. Neither choice stops the run.
 */
export function ConditionPanel({ runId, step }: { runId: string; step: StepRun }) {
  const isLoop = step.kind === 'loop'
  const { busy, error, send } = useGateAnswer<'yes' | 'no'>(runId, step.path)
  return (
    <Gate
      label="Decide a condition"
      icon="diamond"
      title={isLoop ? 'Is this loop done? The AI is not sure' : 'Should this step run? The AI is not sure'}
      note="The run waits for your answer. Neither choice stops it."
      busy={busy !== undefined}
      error={error}
      actions={
        <>
          <span className="spacer" />
          <Button loading={busy === 'no'} disabled={busy === 'yes'} onClick={() => void send('no', { action: 'reject' })}>
            {isLoop ? 'Do another round' : 'Skip the step'}
          </Button>
          <Button variant="primary" loading={busy === 'yes'} disabled={busy === 'no'} onClick={() => void send('yes', { action: 'approve' })}>
            {isLoop ? 'Finish the loop' : 'Run the step'}
          </Button>
        </>
      }
    >
      <pre className="approval__text" role="region" tabIndex={0} aria-label="What the AI was asked">
        {step.pendingCommand?.text || '(nothing shown)'}
      </pre>
    </Gate>
  )
}
