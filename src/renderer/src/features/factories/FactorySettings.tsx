import { useEffect, useState } from 'react'
import type { Factory } from '@shared/domain'
import { api } from '@/api'
import { Button } from '@/components/Button'
import { Field, Switch } from '@/components/Fields'
import { Icon } from '@/components/Icon'
import { cleanBudget } from '@/lib/budget'
import { LimitInput } from '@/components/LimitInput'
import { errorMessage } from '@/lib/errors'
import { countCommandSteps } from '@/lib/steps'
import { confirm } from '@/state/confirm'
import { toast } from '@/state/toasts'
import type { FactoryDraft } from './useFactoryDraft'
import { InfoTip } from '@/components/InfoTip'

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
          <p className="muted">
            Stops a run once it passes a limit. Both are optional.{' '}
            <InfoTip topic="the budget" text="The run fails with “Budget exceeded”. Leave a box empty for no limit." />
          </p>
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
                Command steps run immediately with your permissions, including on a schedule. Only enable this for workflows you wrote or reviewed.{' '}
                <InfoTip topic="trusted commands" text="Exporting never includes this setting, and importing always resets it." />
              </div>
            </div>
          ) : null}
        </div>

        <div className="factory-settings__block">
          <h3 className="factory-settings__title">Project file</h3>
          <p className="muted">
            Save this workflow as <code>.factory/flows/{'<name>'}.flow.json</code> so it can be committed and imported by teammates.{' '}
            <InfoTip topic="the project file" text="Teammates import it with New factory → Import from project folder. Importing never trusts commands and always turns the schedule off." />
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
