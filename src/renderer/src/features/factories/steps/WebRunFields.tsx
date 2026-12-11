import { useState } from 'react'
import type { WebRunConfig } from '@shared/domain'
import { webConfigIssues } from '@shared/domain-helpers'
import { api } from '@/api'
import { Button } from '@/components/Button'
import { Field, NumberField, Select } from '@/components/Fields'
import { Check } from './Check'

/** What a newly switched-on screenshot waits: enough for most pages to finish drawing. */
const DEFAULT_SCREENSHOT_DELAY_SEC = 2

const KEEP_OPTIONS: { value: WebRunConfig['keep']; label: string }[] = [
  { value: 'until-stopped', label: 'Until I stop it (from the project page)' },
  { value: 'run', label: 'Until the run ends' },
  { value: 'step', label: 'Only while this step runs' }
]

function TextInput({ id, value, placeholder, invalid, onChange }: { id: string; value: string; placeholder?: string; invalid?: boolean; onChange(value: string): void }) {
  return <input id={id} className="input input--mono" type="text" spellCheck={false} autoComplete="off" value={value} placeholder={placeholder} aria-invalid={invalid ? true : undefined} onChange={(e) => onChange(e.target.value)} />
}

/** The web part of a "Run the app" step: the dev server's command and address, and what to do once it answers. */
export function WebFields({ config, projectPath, onChange }: { config: WebRunConfig; projectPath: string | undefined; onChange(next: WebRunConfig): void }) {
  const problems = webConfigIssues(config)
  const [suggesting, setSuggesting] = useState<'idle' | 'busy' | 'none' | 'error'>('idle')

  /** Looks at the project's files for a dev script and fills the command and address from it. Nothing runs. */
  const suggest = async (): Promise<void> => {
    if (!projectPath) return
    setSuggesting('busy')
    try {
      const project = (await api.projects.list()).find((p) => p.path === projectPath)
      const found = project ? (await api.appRun.suggest(project.id)).web : undefined
      if (!found) return setSuggesting('none')
      onChange({ ...config, command: found.command, url: found.url })
      setSuggesting('idle')
    } catch {
      setSuggesting('error')
    }
  }

  return (
    <section className="device-block" aria-label="Web">
      <h4 className="device-block__title">Web</h4>
      <Field
        label="Dev server command"
        hint="Runs in the project folder, like npm run dev. It starts as a program, not through a shell, so pipes and && do not work."
        error={config.command === '' ? undefined : problems.command}
      >
        {(id) => <TextInput id={id} value={config.command} placeholder="npm run dev" invalid={Boolean(config.command) && Boolean(problems.command)} onChange={(command) => onChange({ ...config, command })} />}
      </Field>
      <Field label="Address" hint="Where the app answers, on this computer only." error={problems.url}>
        {(id) => <TextInput id={id} value={config.url} placeholder="http://localhost:5173" invalid={Boolean(problems.url)} onChange={(url) => onChange({ ...config, url })} />}
      </Field>
      {projectPath ? (
        <div className="picker-row">
          <Button size="sm" variant="ghost" icon="sparkles" onClick={() => void suggest()} loading={suggesting === 'busy'}>Fill in from the project</Button>
          {suggesting === 'none' ? <span className="field__hint" role="status">No dev script found in package.json.</span> : null}
          {suggesting === 'error' ? <span className="field__hint" role="alert">Could not read the project.</span> : null}
        </div>
      ) : null}
      <Field label="Wait for it to answer (seconds)" hint="The step fails if nothing answers in this time.">
        {(id) => <NumberField id={id} min={5} max={600} value={config.readyTimeoutSec} onCommit={(readyTimeoutSec) => onChange({ ...config, readyTimeoutSec })} />}
      </Field>
      <Field label="How long should it stay running?" hint="A run nobody watches (scheduled or from CI) stops it when the run ends.">
        {(id) => (
          <Select id={id} value={config.keep} onChange={(e) => onChange({ ...config, keep: e.target.value as WebRunConfig['keep'] })}>
            {KEEP_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
          </Select>
        )}
      </Field>
      <Check label="Open it in my browser" description="When it answers, in a run you are watching." checked={config.open} onChange={(open) => onChange({ ...config, open })} />
      <Check
        label="Take a screenshot of the page"
        description="Saved with the run, so you can see how it looked, also in a run nobody watched."
        checked={config.screenshot}
        onChange={(screenshot) => {
          if (screenshot) return onChange({ ...config, screenshot, screenshotDelaySec: config.screenshotDelaySec ?? DEFAULT_SCREENSHOT_DELAY_SEC })
          const { screenshotDelaySec: _delay, ...rest } = config
          onChange({ ...rest, screenshot })
        }}
      />
      {config.screenshot ? (
        <Field label="Wait before the screenshot (seconds)" hint="Gives the page time to finish drawing. 0 takes it right away.">
          {(id) => <NumberField id={id} min={0} max={120} value={config.screenshotDelaySec ?? 0} onCommit={(delay) => onChange({ ...config, screenshotDelaySec: delay })} />}
        </Field>
      ) : null}
    </section>
  )
}
