import { useId, useState } from 'react'
import type { Scorer, Step } from '@shared/domain'
import { MAX_SCORE_LABELS, MAX_SCORERS, MIN_SCORE_LABELS, scorerProblem } from '@shared/scoring-helpers'
import { Button, IconButton } from '@/components/Button'
import { Field, NumberField, Select, TextArea, TextInput } from '@/components/Fields'
import { choiceValue, flattenSteps } from '@/lib/steps'

const NEW_SCORER = (id: string): Scorer => ({
  id,
  name: 'Quality',
  rubric: 'Does the answer do what the task asked, completely and correctly?',
  labels: [
    { value: 'good', score: 1, description: 'Does all of it' },
    { value: 'partial', score: 0.5, description: 'Does some of it' },
    { value: 'bad', score: 0, description: 'Misses the task' }
  ],
  passingScore: 0.5,
  sampling: 0
})

/**
 * Rubric scorers (ADR-0147): after a run, a share of the runs is read by a cheap model that answers with one of your labels. Off until
 * the share is above 0; it costs a little per scored run and counts against the daily limits. A score never changes a run.
 */
export function ScorersPanel({ scorers, steps, onChange }: { scorers: readonly Scorer[]; steps: readonly Step[]; onChange(scorers: Scorer[]): void }) {
  const [open, setOpen] = useState(scorers.length > 0)
  const panelId = useId()
  const answering = flattenSteps(steps).map((f) => f.step).filter((s) => !['loop', 'parallel', 'for-each', 'route', 'command', 'device', 'pull-request', 'quality'].includes(s.kind))
  const set = (i: number, next: Scorer): void => onChange(scorers.map((s, j) => (j === i ? next : s)))
  const add = (): void => {
    onChange([...scorers, NEW_SCORER(choiceValue('quality', scorers.map((s) => s.id)))])
    setOpen(true)
  }
  return (
    <section className="roles" aria-label="Scores">
      <div className="roles__head">
        <button type="button" className="link-button" aria-expanded={open} aria-controls={panelId} onClick={() => setOpen((v) => !v)}>
          Scores{scorers.length > 0 ? ` (${scorers.length})` : ''}
        </button>
        <span className="faint">A cheap model grades a share of the runs against your rubric. Nothing changes because of a score.</span>
        <span className="spacer" />
        <Button size="sm" icon="plus" disabled={scorers.length >= MAX_SCORERS} onClick={add}>
          Add a scorer
        </Button>
      </div>
      {open ? (
        <ul id={panelId} className="roles__list">
          {scorers.length === 0 ? <li className="faint">No scorers. A scorer lets you compare runs, presets and changes to the workflow over time.</li> : null}
          {scorers.map((scorer, i) => {
            const problem = scorerProblem(scorer)
            const setLabel = (k: number, change: Partial<Scorer['labels'][number]>): void =>
              set(i, { ...scorer, labels: scorer.labels.map((l, j) => (j === k ? { ...l, ...change } : l)) })
            return (
              <li key={scorer.id} className="roles__item">
                <div className="sentence">
                  <Field label="Name">{(id) => <TextInput id={id} value={scorer.name} maxLength={60} onChange={(e) => set(i, { ...scorer, name: e.target.value })} />}</Field>
                  <Field label="Grade the answer of">
                    {(id) => (
                      <Select id={id} value={scorer.stepId ?? ''} onChange={(e) => set(i, e.target.value ? { ...scorer, stepId: e.target.value } : (({ stepId: _s, ...rest }) => rest)(scorer))}>
                        <option value="">The last step that answered</option>
                        {answering.map((s) => <option key={s.id} value={s.id}>{s.title}</option>)}
                      </Select>
                    )}
                  </Field>
                  <Field label="Share of runs (%)" hint="0 is off. Each scored run makes one cheap model call.">
                    {(id) => <NumberField id={id} value={scorer.sampling} min={0} max={100} onCommit={(n) => set(i, { ...scorer, sampling: n })} />}
                  </Field>
                  <IconButton size="sm" icon="trash" label={`Remove the scorer ${scorer.name}`} onClick={() => onChange(scorers.filter((_, j) => j !== i))} />
                </div>
                <Field label="Rubric" error={problem}>
                  {(id) => <TextArea id={id} rows={3} value={scorer.rubric} onChange={(e) => set(i, { ...scorer, rubric: e.target.value })} />}
                </Field>
                {scorer.labels.map((label, k) => (
                  <div key={k} className="sentence">
                    <Field label={`Label ${k + 1}`}>
                      {(id) => <TextInput id={id} value={label.value} maxLength={30} onChange={(e) => setLabel(k, { value: e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '-') })} />}
                    </Field>
                    <Field label="Worth (%)">
                      {(id) => <NumberField id={id} value={Math.round(label.score * 100)} min={0} max={100} onCommit={(n) => setLabel(k, { score: n / 100 })} />}
                    </Field>
                    <Field label="Means">
                      {(id) => <TextInput id={id} value={label.description ?? ''} maxLength={200} onChange={(e) => setLabel(k, { description: e.target.value })} />}
                    </Field>
                  </div>
                ))}
                <div className="sentence">
                  <Button size="sm" icon="plus" disabled={scorer.labels.length >= MAX_SCORE_LABELS} onClick={() => set(i, { ...scorer, labels: [...scorer.labels, { value: choiceValue('label', scorer.labels.map((l) => l.value)), score: 0 }] })}>
                    Add a label
                  </Button>
                  <Button size="sm" icon="trash" disabled={scorer.labels.length <= MIN_SCORE_LABELS} onClick={() => set(i, { ...scorer, labels: scorer.labels.slice(0, -1) })}>
                    Remove the last label
                  </Button>
                  <Field label="Passes from (%)">
                    {(id) => <NumberField id={id} value={Math.round(scorer.passingScore * 100)} min={0} max={100} onCommit={(n) => set(i, { ...scorer, passingScore: n / 100 })} />}
                  </Field>
                </div>
              </li>
            )
          })}
        </ul>
      ) : null}
    </section>
  )
}
