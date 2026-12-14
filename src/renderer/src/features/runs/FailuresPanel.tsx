import { useMemo, useState } from 'react'
import type { Run } from '@shared/domain'
import { FAILURE_KIND_LABEL } from '@shared/failures-helpers'
import { MANAGER_ACTION_LABEL, MANAGER_CAUSE_LABEL, MAX_DIAGNOSES_PER_RUN, isModelStepKind } from '@shared/manager'
import { api } from '@/api'
import { Badge } from '@/components/Badge'
import { Button } from '@/components/Button'
import { TextArea, TextInput } from '@/components/Fields'
import { errorMessage } from '@/lib/errors'
import { useAsync } from '@/lib/hooks'
import { navigate } from '@/lib/router'
import { toast } from '@/state/toasts'

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`

/**
 * What the ledger kept about this run's failure and how often the same thing happened before (ADR-0118). It reads and, on a press,
 * closes a failure or saves a note for one that repeated; it never starts a run and calls no model.
 */
export function FailuresPanel({ run, onOpenRun }: { run: Run; onOpenRun?: (runId: string) => void }) {
  const failed = run.status === 'failed' || run.status === 'cancelled'
  const { data, error, loading, reload } = useAsync(
    () => (failed ? Promise.all([api.failures.list({ factoryId: run.factoryId }), api.failures.patterns(run.factory.projectId ? { projectId: run.factory.projectId } : undefined)]) : Promise.resolve(undefined)),
    [run.id, run.status, failed]
  )
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [instructions, setInstructions] = useState<string | undefined>(undefined)

  const view = useMemo(() => {
    if (!data) return undefined
    const [records, patterns] = data
    const mine = records.find((r) => r.runId === run.id)
    if (!mine) return undefined
    const before = records.filter((r) => r.signature === mine.signature && r.runId !== run.id)
    const asked = records.filter((r) => r.runId === run.id && r.diagnosis).length
    return { mine, before: new Set(before.map((r) => r.runId)).size, pattern: patterns.find((p) => p.signature === mine.signature), asked }
  }, [data, run.id])

  if (!failed) return null
  if (error) return <p className="faint failures__note" role="status">The failure ledger could not be read: {error}</p>
  if (loading && !view) return null
  if (!view) return null
  const { mine, before, pattern, asked } = view
  const stepKind = run.stepRuns.find((s) => s.path === mine.stepPath)?.kind
  const diagnosis = mine.diagnosis
  const canFix = !mine.fix && !mine.resolution && isModelStepKind(stepKind) && diagnosis !== undefined && diagnosis.action === 'fix-and-retry'
  const canAsk = !diagnosis && mine.kind !== 'cancelled' && !mine.resolution && asked < MAX_DIAGNOSES_PER_RUN

  const act = async (work: () => Promise<unknown>, done: string): Promise<void> => {
    setBusy(true)
    try {
      await work()
      toast.success(done)
      setNote('')
      reload()
    } catch (e) {
      toast.error('Could not update the ledger', errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="card failures" aria-labelledby={`failures-${run.id}`}>
      <h3 id={`failures-${run.id}`} className="work-run__heading">
        What went wrong{' '}
        <Badge tone={mine.resolution ? 'neutral' : 'warning'}>{mine.resolution ? 'Settled' : 'Open'}</Badge>
      </h3>
      <p className="failures__kind">
        {FAILURE_KIND_LABEL[mine.kind]}
        {mine.stepTitle ? <span className="faint"> · {mine.stepTitle}</span> : null}
      </p>
      <p className="failures__message">{mine.message}</p>
      {mine.explanation ? (
        <p className="failures__why">
          <strong>Why this happened: </strong>
          {mine.explanation}
        </p>
      ) : null}
      <p className="faint">
        {before === 0 ? 'First time this factory fails this way.' : `The same failure happened in ${plural(before, 'earlier run', 'earlier runs')} of this factory.`}
      </p>
      {mine.resolution?.note ? <p className="faint">Settled: {mine.resolution.note}</p> : null}
      {!mine.resolution ? (
        <div className="failures__actions">
          <TextInput value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} placeholder="How it was settled (optional)" aria-label="How this failure was settled" />
          <Button size="sm" disabled={busy} onClick={() => void act(() => api.failures.resolve(mine.id, note), 'Failure marked as settled')}>Mark as settled</Button>
          {pattern && run.factory.projectId ? (
            <Button size="sm" variant="primary" disabled={busy} onClick={() => void act(() => api.failures.proposeNote(pattern.signature, run.factory.projectId as string), 'Saved as a project note')}>
              Save as a project note
            </Button>
          ) : null}
        </div>
      ) : null}
      {canAsk ? (
        <div className="failures__actions">
          <Button size="sm" icon="sparkles" disabled={busy} loading={busy} onClick={() => void act(() => api.failures.diagnose(mine.id), 'Diagnosis ready')}>Find the cause</Button>
          <span className="faint">Asks a cheap model once. It only answers: nothing runs until you press a button below.</span>
        </div>
      ) : null}
      {diagnosis ? (
        <div className="failures__diagnosis" role="group" aria-label="The manager’s diagnosis">
          <p className="failures__kind">
            {MANAGER_CAUSE_LABEL[diagnosis.cause]} <Badge tone="info">{MANAGER_ACTION_LABEL[diagnosis.action]}</Badge>
          </p>
          <p>{diagnosis.text}</p>
          {diagnosis.note ? <p className="faint">{diagnosis.note}</p> : null}
          {canFix ? (
            <>
              <label className="failures__label" htmlFor={`fix-${mine.id}`}>What the step should do differently (you can edit it)</label>
              <TextArea id={`fix-${mine.id}`} rows={4} maxLength={2000} value={instructions ?? diagnosis.fixInstructions ?? ''} onChange={(e) => setInstructions(e.target.value)} />
              <div className="failures__actions">
                <Button
                  size="sm"
                  variant="primary"
                  icon="skip"
                  disabled={busy}
                  loading={busy}
                  onClick={() => {
                    setBusy(true)
                    api.failures.applyFix(mine.id, instructions ?? diagnosis.fixInstructions).then(
                      ({ runId }) => {
                        toast.success('Retrying with the fix')
                        if (onOpenRun) onOpenRun(runId)
                        else navigate({ page: 'history', runId })
                      },
                      (e: unknown) => {
                        toast.error('Could not start the fix', errorMessage(e))
                        setBusy(false)
                      }
                    )
                  }}
                >
                  Fix and retry
                </Button>
                <span className="faint">Resumes this run: finished steps are kept and the failing step runs again with these instructions.</span>
              </div>
            </>
          ) : null}
          {diagnosis.action === 'change-the-step' ? (
            <div className="failures__actions">
              <Button size="sm" onClick={() => navigate({ page: 'factory', id: run.factoryId, tab: 'steps' })}>Open the steps</Button>
              <span className="faint">The cause is in the step itself. Nothing is changed for you.</span>
            </div>
          ) : null}
          {mine.fix ? <p className="faint">A fix was started for this failure. If it comes back, a person decides.</p> : null}
        </div>
      ) : null}
      {pattern && !mine.resolution ? <p className="faint failures__note">This repeated in {plural(pattern.runs.length, 'run', 'runs')}. A note saves fixed text about it for every factory of the project; nothing is saved until you press.</p> : null}
    </section>
  )
}
