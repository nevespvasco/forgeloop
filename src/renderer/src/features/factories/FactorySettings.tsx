import { useEffect, useState } from 'react'
import type { Factory } from '@shared/domain'
import { api } from '@/api'
import { Button } from '@/components/Button'
import { Field, Switch } from '@/components/Fields'
import { Icon } from '@/components/Icon'
import { cleanBudget, parseOptionalPositive } from '@/lib/budget'
import { errorMessage } from '@/lib/errors'
import { countCommandSteps } from '@/lib/steps'
import { confirm } from '@/state/confirm'
import { toast } from '@/state/toasts'
import type { FactoryDraft } from './useFactoryDraft'

interface LimitProps {
  id: string
  label: string
  value: number | undefined
  integer?: boolean
  placeholder: string
  prefix?: string
  onCommit(value: number | undefined): void
}

/** Optional positive number. Only a valid value (or an empty box = no limit) is saved; otherwise the message explains why not. */
function LimitInput({ id, label, value, integer, placeholder, prefix, onCommit }: LimitProps) {
  const [text, setText] = useState(value === undefined ? '' : String(value))
  const [error, setError] = useState<string>()

  useEffect(() => {
    const parsed = parseOptionalPositive(text, { label, integer })
    if (parsed.ok && parsed.value === value) return
    if (!parsed.ok) return // do not clobber what the user is still typing
    setText(value === undefined ? '' : String(value))
    // `text` is deliberately not a dependency: this only reacts to the saved value changing underneath us.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value])

  return (
    <div className="limit">
      <div className="limit__control">
        {prefix ? <span className="limit__prefix" aria-hidden="true">{prefix}</span> : null}
        <input
          id={id}
          className={`input input--number${prefix ? ' limit__input--prefixed' : ''}`}
          inputMode="decimal"
          value={text}
          placeholder={placeholder}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? `${id}-error` : undefined}
          onChange={(e) => {
            setText(e.target.value)
            const parsed = parseOptionalPositive(e.target.value, { label, integer })
            if (parsed.ok) {
              setError(undefined)
              if (parsed.value !== value) onCommit(parsed.value)
            } else {
              setError(parsed.error)
            }
          }}
        />
      </div>
      {error ? <p id={`${id}-error`} className="field__error" role="alert">{error}</p> : null}
    </div>
  )
}

/** Run limits and command trust for one factory. */
export function FactorySettings({ draft }: { draft: FactoryDraft }) {
  const { factory, update } = draft
  if (!factory) return null
  const commands = countCommandSteps(factory.steps)
  const budget = factory.budget
  const projectPath = factory.context.projectPath
  const [saving, setSaving] = useState(false)

  const saveIntoProject = async (): Promise<void> => {
    setSaving(true)
    try {
      await draft.saveNow() // export what is on screen, not an older saved copy
      const { file, created } = await api.factories.exportToProject(factory.id)
      toast.success(created ? 'Saved into the project' : 'Project file updated', `${file}. Commit it with your code to share this workflow.`)
    } catch (error) {
      toast.error('Could not save into the project', errorMessage(error))
    } finally {
      setSaving(false)
    }
  }

  const setBudget = (patch: { maxCostUsd?: number | undefined; maxTokens?: number | undefined }): void =>
    update((f) => {
      const next = { maxCostUsd: f.budget?.maxCostUsd, maxTokens: f.budget?.maxTokens, ...patch }
      return withBudget(f, cleanBudget(next.maxCostUsd, next.maxTokens))
    })

  const setTrust = async (on: boolean): Promise<void> => {
    if (on) {
      const ok = await confirm({
        title: 'Trust commands in this factory?',
        message:
          'Command steps will run immediately, without showing you the command first. Anyone who can change this factory can then run any shell command as you. Imported factories never inherit this setting.',
        confirmLabel: 'Trust commands',
        danger: true
      })
      if (!ok) return
    }
    update((f) => {
      const { trustCommands: _old, ...rest } = f
      return on ? { ...rest, trustCommands: true } : rest
    })
  }

  return (
    <section className="card factory-settings" aria-labelledby="safety-heading">
      <h2 id="safety-heading" className="design__heading">Safety and budget</h2>

      <div className="stack">
        <div className="factory-settings__block">
          <h3 className="factory-settings__title">Budget</h3>
          <p className="muted">Stops a run (as failed, “Budget exceeded”) once it passes a limit. Both are optional; leave a box empty for no limit.</p>
          <div className="form-row">
            <Field label="Max cost (USD)" hint="Uses provider pricing from Settings. Steps without pricing are not counted.">
              {(id) => (
                <LimitInput id={id} label="Max cost" prefix="$" value={budget?.maxCostUsd} placeholder="No limit" onCommit={(maxCostUsd) => setBudget({ maxCostUsd })} />
              )}
            </Field>
            <Field label="Max tokens" hint="Input and output tokens of the whole run.">
              {(id) => (
                <LimitInput id={id} label="Max tokens" integer value={budget?.maxTokens} placeholder="No limit" onCommit={(maxTokens) => setBudget({ maxTokens })} />
              )}
            </Field>
          </div>
        </div>

        <div className="factory-settings__block">
          <h3 className="factory-settings__title">Commands</h3>
          <Switch
            checked={factory.trustCommands === true}
            onChange={(on) => void setTrust(on)}
            label="Trust commands (run without asking)"
            description={
              commands > 0
                ? `Off by default. This factory has ${commands} command step${commands === 1 ? '' : 's'}; each one asks for approval before it runs.`
                : 'Off by default. Applies to command steps; this factory has none yet.'
            }
          />
          {factory.trustCommands ? (
            <div className="callout callout--warning" role="note">
              <Icon name="alert" size={16} />
              <div className="callout__body">
                <div className="callout__title">Commands run without asking</div>
                Every command step in this factory runs immediately with your permissions, including during scheduled runs. Only enable this for workflows you wrote or reviewed. Exporting never includes this setting, and importing always resets it.
              </div>
            </div>
          ) : null}
        </div>

        <div className="factory-settings__block">
          <h3 className="factory-settings__title">Project file</h3>
          <p className="muted">
            Save this workflow as <code>.factory/flows/{'<name>'}.flow.json</code> in the project folder, so it can be committed with the code and imported by teammates
            (<em>New factory → Import from project folder</em>). Importing never trusts commands and always turns the schedule off.
          </p>
          <div className="row">
            <Button icon="download" loading={saving} disabled={!projectPath} onClick={() => void saveIntoProject()}>Save into project</Button>
            {!projectPath ? <span className="faint">Choose a project folder on the Context tab first.</span> : null}
          </div>
        </div>
      </div>
    </section>
  )
}

function withBudget(factory: Factory, budget: Factory['budget']): Factory {
  const { budget: _old, ...rest } = factory
  return budget ? { ...rest, budget } : rest
}
