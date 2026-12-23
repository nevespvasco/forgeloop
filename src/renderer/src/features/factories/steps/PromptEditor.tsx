import { useId, useMemo, useRef, useState, type RefObject } from 'react'
import type { PromptRefineAction } from '@shared/api'
import type { Step } from '@shared/domain'
import { api } from '@/api'
import { Button } from '@/components/Button'
import { TextArea, TextInput } from '@/components/Fields'
import { Icon } from '@/components/Icon'
import { Menu, type MenuItem } from '@/components/Menu'
import { errorMessage } from '@/lib/errors'
import { applySuggestion } from '@/lib/promptRefine'
import { CONTAINER_KINDS, flattenSteps } from '@/lib/steps'
import { BASE_VARIABLES } from '@/lib/templateLint'
import { toast } from '@/state/toasts'
import type { LintIssues, StepIssues } from './stepIssues'
import { VARIABLE_NAMES } from './variableNames'

function LintList({ issues }: { issues: LintIssues }) {
  if (issues.length === 0) return null
  return (
    <ul className="lint" aria-label="Problems with variables">
      {issues.map((issue) => (
        <li key={`${issue.start}-${issue.token}`} className="lint__item">
          <Icon name="alert" size={13} />
          <span>
            <code className="lint__token">{issue.token}</code> line {issue.line}: {issue.message}
          </span>
        </li>
      ))}
    </ul>
  )
}

/** What a step's text may use: what every step can, then the answer of every step that runs before it. */
function variableItems(rootSteps: readonly Step[], step: Step, retryVariables: boolean, inLoop: boolean, inEach: boolean, onInsert: (token: string) => void): MenuItem[] {
  const flat = flattenSteps(rootSteps)
  const index = flat.findIndex((f) => f.step.id === step.id)
  const current = flat[index]
  // Parallel siblings run at the same time, so their outputs are not available to each other.
  const earlier = flat.slice(0, Math.max(index, 0)).filter((f) => !CONTAINER_KINDS.includes(f.step.kind) && !(current?.groupId !== undefined && f.groupId === current.groupId))
  const base: MenuItem[] = BASE_VARIABLES.filter((v) => (!v.loopOnly || inLoop) && (!v.eachOnly || inEach) && (!v.retryOnly || retryVariables)).map((v) => ({
    id: v.name,
    label: VARIABLE_NAMES[v.name] ?? v.name,
    description: v.retryOnly && step.gate !== 'after' ? `{{${v.name}}} · needs “Stop for you: after the answer”` : `{{${v.name}}}`,
    onSelect: () => onInsert(`{{${v.name}}}`)
  }))
  const outputs: MenuItem[] = earlier.map(({ step: s }, i) => ({
    id: `out-${s.id}`,
    label: `Answer of “${s.title}”`,
    separated: i === 0,
    onSelect: () => onInsert(`{{steps.${s.id}.output}}`)
  }))
  return [...base, ...outputs]
}

const REFINE_LABEL: Record<PromptRefineAction, string> = { tighten: 'Tighten the wording', acceptance: 'Add acceptance criteria', checklist: 'Turn into a checklist', explain: 'Explain the variables' }

interface FieldProps {
  step: Step
  rootSteps: readonly Step[]
  issues: StepIssues
  lint: LintIssues
  label: string
  hint?: string
  value: string
  placeholder?: string
  /** One line of text. */
  single?: boolean
  rows?: number
  /** Whether "Your feedback" and "The answer you rejected" are filled here: only a step's own instructions get them. */
  retryVariables?: boolean
  /** Offers to rewrite the text with a model. */
  refinable?: boolean
  onText(value: string): void
}

/** A text the run fills in: its variables are one visible button away, and problems with them are listed under it. */
export function TemplateField({ step, rootSteps, issues, lint, label, hint, value, placeholder, single, rows = 4, retryVariables = false, refinable, onText }: FieldProps) {
  const id = useId()
  const ref = useRef<HTMLTextAreaElement & HTMLInputElement>(null)
  // Menus and undo run later: they must see the text and the handler as they are then.
  const latest = useRef({ value, onText })
  latest.current = { value, onText }
  // What comes back from a model is a suggestion to accept or discard, shown as plain text.
  const [suggestion, setSuggestion] = useState<{ action: PromptRefineAction; original: string; start: number; end: number; text: string } | null>(null)
  const [refining, setRefining] = useState(false)

  const refine = async (action: PromptRefineAction): Promise<void> => {
    const el = ref.current
    const picked = el && el.selectionEnd > el.selectionStart && value.slice(el.selectionStart, el.selectionEnd).trim() !== ''
    const start = picked ? el.selectionStart : 0
    const end = picked ? el.selectionEnd : value.length
    const original = value.slice(start, end)
    setRefining(true)
    try {
      const { text } = await api.planner.refinePrompt({ text: original, action })
      setSuggestion({ action, original, start, end, text })
    } catch (error) {
      toast.error('Could not improve the text', errorMessage(error))
    } finally {
      setRefining(false)
    }
  }
  const accept = (mode: 'replace' | 'append'): void => {
    if (!suggestion) return
    const before = value
    const next = applySuggestion(value, suggestion, mode)
    onText(next)
    setSuggestion(null)
    toast.undoable('Text updated', 'The suggestion was added to the step.', () => {
      if (latest.current.value === next) latest.current.onText(before)
      else toast.info('Not undone', 'The text changed since, so it was left as it is.')
    })
  }

  const insert = (token: string): void => {
    const el = ref.current
    const text = latest.current.value
    const start = el?.selectionStart ?? text.length
    const end = el?.selectionEnd ?? start
    latest.current.onText(text.slice(0, start) + token + text.slice(end))
    requestAnimationFrame(() => {
      el?.focus()
      el?.setSelectionRange(start + token.length, start + token.length)
    })
  }
  const items = useMemo(() => variableItems(rootSteps, step, retryVariables, issues.ctx.inLoop, issues.ctx.inEach === true, insert), [rootSteps, step, retryVariables, issues.ctx.inLoop, issues.ctx.inEach]) // eslint-disable-line react-hooks/exhaustive-deps

  const shared = { id, value, placeholder, spellCheck: false, 'aria-describedby': hint ? `${id}-hint` : undefined }
  return (
    <div className="prompt">
      <div className="prompt__bar">
        <label className="field__label" htmlFor={id}>{label}</label>
        <span className="prompt__tools">
          {refinable ? (
            <Menu
              label={refining ? 'Working…' : 'Improve with AI'}
              icon="sparkles"
              size="sm"
              variant="ghost"
              align="end"
              items={(['tighten', 'acceptance', 'checklist', 'explain'] as const).map<MenuItem>((action, i) => ({
                id: action,
                label: REFINE_LABEL[action],
                description: i > 0 ? undefined : value.trim() ? 'The text you selected, or all of it' : 'Write something first',
                disabled: refining || !value.trim(),
                onSelect: () => void refine(action)
              }))}
            />
          ) : null}
          <Menu label="Insert variable" icon="braces" size="sm" variant="ghost" align="end" items={items} />
        </span>
      </div>
      {single ? (
        <TextInput ref={ref as RefObject<HTMLInputElement | null>} {...shared} onChange={(e) => onText(e.target.value)} />
      ) : (
        <TextArea ref={ref as RefObject<HTMLTextAreaElement | null>} mono className="prompt__textarea" rows={rows} {...shared} onChange={(e) => onText(e.target.value)} />
      )}
      {hint ? <p id={`${id}-hint`} className="field__hint">{hint}</p> : null}
      {suggestion ? (
        <section className="prompt__suggestion" aria-label="Suggestion from the model">
          <p className="field__hint">A suggestion. Nothing changes until you accept it.</p>
          <TextArea mono aria-label="Suggested text" readOnly rows={Math.min(10, Math.max(3, suggestion.text.split('\n').length))} value={suggestion.text} />
          <div className="prompt__suggestion-actions">
            <Button size="sm" variant="ghost" onClick={() => setSuggestion(null)}>{suggestion.action === 'explain' ? 'Close' : 'Discard'}</Button>
            {suggestion.action === 'explain' ? null : suggestion.action === 'tighten' ? (
              <Button size="sm" variant="primary" onClick={() => accept('replace')}>Replace the text</Button>
            ) : (
              <Button size="sm" variant="primary" onClick={() => accept('append')}>Add below the text</Button>
            )}
          </div>
        </section>
      ) : null}
      <LintList issues={lint} />
    </div>
  )
}

interface Props {
  step: Step
  rootSteps: readonly Step[]
  issues: StepIssues
  hint?: string
  onChange(step: Step): void
}

/** What the model is asked to do: the main thing of a model step. */
export function Instructions({ step, rootSteps, issues, hint, onChange }: Props) {
  return (
    <TemplateField
      step={step}
      rootSteps={rootSteps}
      issues={issues}
      lint={issues.prompt}
      label="Instructions"
      hint={hint}
      value={step.prompt}
      rows={Math.min(16, Math.max(6, step.prompt.split('\n').length + 1))}
      retryVariables
      refinable
      onText={(prompt) => onChange({ ...step, prompt })}
    />
  )
}

export function SystemPrompt({ step, rootSteps, issues, onChange }: Props) {
  return (
    <TemplateField
      step={step}
      rootSteps={rootSteps}
      issues={issues}
      lint={issues.system}
      label="System prompt"
      hint="Frames the whole step, such as a role or house rules."
      placeholder="e.g. You are a careful reviewer. Prefer small changes."
      value={step.system}
      refinable
      onText={(system) => onChange({ ...step, system })}
    />
  )
}
