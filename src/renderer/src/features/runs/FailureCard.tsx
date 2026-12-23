import { useMemo, useState } from 'react'
import { Disclosure } from 'aifactory-ui'
import type { Run } from '@shared/domain'
import { FAILURE_KIND_LABEL } from '@shared/failures-helpers'
import { isModelStepKind, MANAGER_ACTION_LABEL, MANAGER_CAUSE_LABEL, MAX_DIAGNOSES_PER_RUN } from '@shared/manager'
import { describeResumePoint, resumePoint } from '@shared/resume-helpers'
import { api } from '@/api'
import { Button } from '@/components/Button'
import { Card } from '@/components/Card'
import { ErrorState } from '@/components/EmptyState'
import { Field, TextArea, TextInput } from '@/components/Fields'
import { Icon } from '@/components/Icon'
import { Link } from '@/components/Link'
import { errorMessage } from '@/lib/errors'
import { pluralize } from '@/lib/format'
import { useAsync } from '@/lib/hooks'
import { navigate } from '@/lib/router'
import { isBudgetExceeded } from '@/lib/runs'
import { useBusy } from '@/lib/useBusy'
import { toast } from '@/state/toasts'
import { failureTitle } from './runView'

/**
 * A run that ended early: what went wrong and the one thing to press. The error and *Continue* come from the run itself; what the
 * failure ledger adds (how often, the cause, a fix) appears when it is there (ADR-0118, ADR-0119). Nothing here starts by itself.
 */
export function FailureCard({ run, designChanged, onOpenRun }: { run: Run; designChanged: boolean; onOpenRun(runId: string): void }) {
  const projectId = run.factory.projectId
  const { data, error, reload } = useAsync(() => Promise.all([api.failures.list({ factoryId: run.factoryId }), api.failures.patterns(projectId ? { projectId } : undefined)]), [run.id, run.status])
  const [note, setNote] = useState('')
  const [instructions, setInstructions] = useState<string>()
  const { busy, run: work } = useBusy<'resume' | 'fix' | 'diagnose' | 'settle' | 'note'>()

  const ledger = useMemo(() => {
    if (!data) return undefined
    const [records, patterns] = data
    const mine = records.find((r) => r.runId === run.id)
    if (!mine) return undefined
    return {
      mine,
      earlier: new Set(records.filter((r) => r.signature === mine.signature && r.runId !== run.id).map((r) => r.runId)).size,
      pattern: patterns.find((p) => p.signature === mine.signature),
      asked: records.filter((r) => r.runId === run.id && r.diagnosis).length
    }
  }, [data, run.id])
  const mine = ledger?.mine
  const diagnosis = mine?.diagnosis
  const stepKind = run.stepRuns.find((s) => s.path === mine?.stepPath)?.kind
  const canFix = !!mine && !mine.fix && !mine.resolution && isModelStepKind(stepKind) && diagnosis?.action === 'fix-and-retry'
  const canAsk = !!mine && !diagnosis && mine.kind !== 'cancelled' && !mine.resolution && (ledger?.asked ?? 0) < MAX_DIAGNOSES_PER_RUN
  const limit = isBudgetExceeded(run)
  const message = (run.error ?? mine?.message)?.replace(/^budget exceeded:?\s*/i, '')
  const point = resumePoint(run.factory.steps, run.stepRuns)

  const act = (key: NonNullable<typeof busy>, task: () => Promise<unknown>, failure: string, done?: string): void =>
    void work(key, async () => {
      try {
        await task()
        if (done) toast.success(done)
      } catch (e) {
        toast.error(failure, errorMessage(e))
      }
    })
  const locked = (key: NonNullable<typeof busy>): { loading: boolean; disabled: boolean } => ({ loading: busy === key, disabled: busy !== undefined && busy !== key })
  const resume = (
    <Button variant={canFix ? 'secondary' : 'primary'} icon="play" {...locked('resume')} onClick={() => act('resume', async () => onOpenRun((await api.runs.resume(run.id)).runId), 'Could not continue the run')}>
      {point ? describeResumePoint(point) : 'Continue'}
    </Button>
  )

  return (
    <Card as="section" className={`run-card${run.status === 'failed' ? ' run-card--failed' : ''}`} aria-label="What went wrong">
      <div className="run-card__head">
        <Icon name={run.status === 'failed' ? 'errorCircle' : 'ban'} size={18} />
        <h3 className="run-card__title">{failureTitle(run)}</h3>
      </div>
      {message ? <p className="run-card__error" role="alert">{message}</p> : null}
      {mine?.explanation ? <p><strong>Why this happened:</strong> {mine.explanation}</p> : null}
      {ledger && ledger.earlier > 0 ? <p className="muted">The same failure happened in {pluralize(ledger.earlier, 'earlier run')} of this factory.</p> : null}

      {diagnosis ? (
        <div className="run-card__part" role="group" aria-label="The cause">
          <p><strong>{MANAGER_CAUSE_LABEL[diagnosis.cause]}.</strong> {diagnosis.text}</p>
          {diagnosis.note ? <p className="muted">{diagnosis.note}</p> : null}
          {canFix ? (
            <Field label="What the step should do differently" hint="You can edit this. Finished steps are kept, and the step that failed runs again with it.">
              {(id) => <TextArea id={id} rows={4} maxLength={2000} value={instructions ?? diagnosis.fixInstructions ?? ''} onChange={(e) => setInstructions(e.target.value)} />}
            </Field>
          ) : (
            <p className="muted">{mine?.fix ? 'A fix was already started for this failure. If it comes back, it is for you to decide.' : `Suggested: ${MANAGER_ACTION_LABEL[diagnosis.action]}.`}</p>
          )}
          {diagnosis.action === 'change-the-step' ? (
            <p><Link to={{ page: 'factory', id: run.factoryId, tab: 'steps' }}>Open the steps</Link> <span className="muted">Nothing is changed for you.</span></p>
          ) : null}
        </div>
      ) : null}

      <p className="muted">
        {limit
          ? 'Continuing keeps the limit this run started with, so it may stop again. To give it more room, raise the factory’s limit and use “Run again with the current steps” in the menu above. A daily limit still wins over it.'
          : `Continuing keeps the finished steps${point?.kind === 'loop' ? ', and the loop gets its full number of rounds again' : ''}.${designChanged ? ' It uses the steps this run had, not your later edits.' : ''}`}
      </p>
      <div className="run-card__actions">
        {limit ? <Button onClick={() => navigate({ page: 'factory', id: run.factoryId, tab: 'settings', part: 'limits' })}>Open the factory’s limit</Button> : null}
        {canAsk ? (
          <Button icon="sparkles" {...locked('diagnose')} onClick={() => act('diagnose', async () => { await api.failures.diagnose(mine.id); reload() }, 'Could not find the cause')}>Find the cause</Button>
        ) : null}
        <span className="spacer" />
        {resume}
        {canFix ? (
          <Button variant="primary" icon="refresh" {...locked('fix')} onClick={() => act('fix', async () => onOpenRun((await api.failures.applyFix(mine.id, instructions ?? diagnosis.fixInstructions)).runId), 'Could not start the fix', 'Trying again with the fix')}>
            Fix and retry
          </Button>
        ) : null}
      </div>
      {canAsk ? <p className="muted">“Find the cause” asks a cheap model once. It only answers: nothing runs until you press.</p> : null}

      {error ? <ErrorState compact title="Could not read what is kept about this failure" message={error} onRetry={reload} /> : null}
      {mine ? (
        <Disclosure summary={mine.resolution ? 'Settled' : 'Keep a record of this failure'}>
          <div className="run-card__part">
            <p className="muted">{FAILURE_KIND_LABEL[mine.kind]}{mine.stepTitle ? ` · ${mine.stepTitle}` : ''}</p>
            {mine.resolution ? (
              <p>{mine.resolution.note ? `How it was settled: ${mine.resolution.note}` : 'Marked as settled.'}</p>
            ) : (
              <>
                <Field label="How it was settled (optional)">{(id) => <TextInput id={id} value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} />}</Field>
                <div className="run-card__actions">
                  <Button size="sm" {...locked('settle')} onClick={() => act('settle', async () => { await api.failures.resolve(mine.id, note); setNote(''); reload() }, 'Could not mark it as settled', 'Marked as settled')}>Mark as settled</Button>
                  {ledger?.pattern && projectId ? (
                    <Button size="sm" {...locked('note')} onClick={() => act('note', async () => { await api.failures.proposeNote(ledger.pattern!.signature, projectId); reload() }, 'Could not save the note', 'Saved as a project note')}>Save as a project note</Button>
                  ) : null}
                </div>
                {ledger?.pattern && projectId ? <p className="muted">This repeated in {pluralize(ledger.pattern.runs.length, 'run')}. The note gives every factory of the project a fixed text about it.</p> : null}
              </>
            )}
          </div>
        </Disclosure>
      ) : null}
    </Card>
  )
}
