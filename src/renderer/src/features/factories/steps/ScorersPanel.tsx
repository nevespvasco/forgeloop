import type { Scorer, Step } from '@shared/domain'
import { MAX_SCORE_LABELS, MAX_SCORERS, MIN_SCORE_LABELS, scorerProblem } from '@shared/scoring-helpers'
import { Button, IconButton } from '@/components/Button'
import { Field, NumberField, Select, TextArea, TextInput } from '@/components/Fields'
import { choiceValue, flattenSteps } from '@/lib/steps'
import { toast } from '@/state/toasts'
import { isModelKind } from './stepText'
import { useUndoableList } from './useUndoableList'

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

/** What a closed "Scores" group says when a score cannot be used. */
export const scoresIssue = (scorers: readonly Scorer[]): string | undefined => (scorers.some((s) => scorerProblem(s)) ? 'A score needs fixing' : undefined)

/**
 * Rubric scorers (ADR-0147): after a run, a share of the runs is read by a cheap model that answers with one of your labels. Off until
 * the share is above 0; it costs a little per scored run and counts against the daily limits. A score never changes a run.
 */
export function ScorersPanel({ scorers, steps, onChange }: { scorers: readonly Scorer[]; steps: readonly Step[]; onChange(scorers: Scorer[]): void }) {
  const latest = useUndoableList({ scorers, onChange })
  const answering = flattenSteps(steps).map((f) => f.step).filter(isModelKind)
  const set = (i: number, next: Scorer): void => onChange(scorers.map((s, j) => (j === i ? next : s)))
  const remove = (i: number): void => {
    const scorer = scorers[i]
    if (!scorer) return
    onChange(scorers.filter((_, j) => j !== i))
    toast.undoable('Score removed', scorer.name, () => {
      const now = latest.current
      if (now.scorers.some((s) => s.id === scorer.id)) return
      const next = [...now.scorers]
      next.splice(Math.min(i, next.length), 0, scorer)
      now.onChange(next)
    })
  }
  return (
    <>
      <p className="field__hint">After a run, a cheap model grades the answer. It costs a little each time and counts toward your daily limits. A score never changes a run.</p>
      {scorers.length > 0 ? (
        <ul className="roles__list" aria-label="Scores">
          {scorers.map((scorer, i) => {
            const problem = scorerProblem(scorer)
            const setLabel = (k: number, change: Partial<Scorer['labels'][number]>): void =>
              set(i, { ...scorer, labels: scorer.labels.map((l, j) => (j === k ? { ...l, ...change } : l)) })
            return (
              <li key={scorer.id} className="roles__item">
                <div className="roles__row">
                  <Field label="Name">{(id) => <TextInput id={id} value={scorer.name} maxLength={60} onChange={(e) => set(i, { ...scorer, name: e.target.value })} />}</Field>
                  <Field label="Grade the answer of">
                    {(id) => (
                      <Select id={id} value={scorer.stepId ?? ''} onChange={(e) => set(i, e.target.value ? { ...scorer, stepId: e.target.value } : (({ stepId: _s, ...rest }) => rest)(scorer))}>
                        <option value="">The last step that answered</option>
                        {answering.map((s) => <option key={s.id} value={s.id}>{s.title}</option>)}
                      </Select>
                    )}
                  </Field>
                  <IconButton size="sm" icon="trash" label={`Remove the score ${scorer.name}`} onClick={() => remove(i)} />
                </div>
                <Field label="Runs to grade (%)" hint={scorer.sampling === 0 ? 'Off: at 0 no run is graded.' : undefined}>
                  {(id) => <NumberField id={id} value={scorer.sampling} min={0} max={100} onCommit={(n) => set(i, { ...scorer, sampling: n })} />}
                </Field>
                <Field label="What a good answer looks like" error={problem}>
                  {(id) => <TextArea id={id} rows={3} value={scorer.rubric} onChange={(e) => set(i, { ...scorer, rubric: e.target.value })} />}
                </Field>
                <ul className="roles__labels" aria-label={`Grades of ${scorer.name}`}>
                  {scorer.labels.map((label, k) => (
                    <li key={k} className="roles__label">
                      <Field label="Grade">
                        {(id) => <TextInput id={id} value={label.value} maxLength={30} onChange={(e) => setLabel(k, { value: e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '-') })} />}
                      </Field>
                      <Field label="Worth (%)">
                        {(id) => <NumberField id={id} value={Math.round(label.score * 100)} min={0} max={100} onCommit={(n) => setLabel(k, { score: n / 100 })} />}
                      </Field>
                      <Field label="Means">
                        {(id) => <TextInput id={id} value={label.description ?? ''} maxLength={200} onChange={(e) => setLabel(k, { description: e.target.value })} />}
                      </Field>
                      <IconButton size="sm" icon="trash" label={`Remove the grade ${label.value}`} disabled={scorer.labels.length <= MIN_SCORE_LABELS} onClick={() => set(i, { ...scorer, labels: scorer.labels.filter((_, j) => j !== k) })} />
                    </li>
                  ))}
                </ul>
                <div>
                  <Button size="sm" icon="plus" disabled={scorer.labels.length >= MAX_SCORE_LABELS} onClick={() => set(i, { ...scorer, labels: [...scorer.labels, { value: choiceValue('grade', scorer.labels.map((l) => l.value)), score: 0 }] })}>
                    Add a grade
                  </Button>
                </div>
                <Field label="Passes from (%)">
                  {(id) => <NumberField id={id} value={Math.round(scorer.passingScore * 100)} min={0} max={100} onCommit={(n) => set(i, { ...scorer, passingScore: n / 100 })} />}
                </Field>
              </li>
            )
          })}
        </ul>
      ) : null}
      <div><Button size="sm" icon="plus" disabled={scorers.length >= MAX_SCORERS} onClick={() => onChange([...scorers, NEW_SCORER(choiceValue('quality', scorers.map((s) => s.id)))])}>Add a score</Button></div>
    </>
  )
}
