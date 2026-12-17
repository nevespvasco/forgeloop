import type { DeviceStepConfig } from '@shared/domain'
import { appRunOf, appPlatformsOf, describeAppRun, deviceStepNeedsProject } from '@shared/domain-helpers'
import { Field, NumberField } from '@/components/Fields'
import { withApp } from '@/lib/deviceStep'
import { newWebConfig } from '@/lib/steps'
import { RunAppEditor } from '@/features/projects/RunAppEditor'
import type { BodyProps } from './bodies'
import { RememberRow, ReviewRow, RunsRow } from './commonRows'
import { Check } from './Check'
import { FolderCallout } from './FolderCallout'
import { SettingsGroup } from './SettingRow'

const DEFAULT_TEST_TIMEOUT_SEC = 1200

/**
 * The editor of a "Run the app" step (ADR-0036, ADR-0065): tick where it runs (web, Android, iOS), then set up each one.
 * Every action starts off; a mobile platform with none just gets the device ready for the steps after it.
 */
export function DeviceStepBody({ step, rootSteps, projectPath, issues, onChange }: BodyProps) {
  const app = appRunOf(step) ?? { web: newWebConfig() }
  const platforms = appPlatformsOf(app)
  const wantsFolder = Boolean(app.web) || (['android', 'ios'] as const).some((platform) => app[platform] && deviceStepNeedsProject({ ...(app[platform] as DeviceStepConfig), platform }))
  const anyTests = (['android', 'ios'] as const).some((platform) => (platform === 'android' ? app.android?.test?.android : app.ios?.test?.ios))
  const summary = describeAppRun(app)

  return (
    <>
      {wantsFolder && !projectPath ? <FolderCallout>Starting the web app and installing or testing a mobile app use the project folder. Set it on the project.</FolderCallout> : null}

      <RunAppEditor app={app} projectPath={projectPath} tests onChange={(next) => onChange(withApp(step, next))} />

      {anyTests ? (
        <section className="device-block" aria-label="Tests">
          <h4 className="device-block__title">Tests</h4>
          <Field label="Time limit (seconds)" hint={`The tests are stopped after this long. Default ${DEFAULT_TEST_TIMEOUT_SEC}.`}>
            {(id) => <NumberField id={id} min={1} max={3600} value={step.timeoutSec ?? DEFAULT_TEST_TIMEOUT_SEC} onCommit={(timeoutSec) => onChange({ ...step, timeoutSec: timeoutSec === DEFAULT_TEST_TIMEOUT_SEC ? undefined : timeoutSec })} />}
          </Field>
          <Check label="Failing tests do not stop the run" description="A later step can read the result, for a test and fix loop." checked={step.allowFailure ?? false} onChange={(allowFailure) => onChange({ ...step, allowFailure: allowFailure || undefined })} />
        </section>
      ) : null}

      {summary.length > 0 ? (
        <section className="device-block" aria-label="What this step will do">
          <ol className="plan" aria-label="What this step will do">
            {summary.map((line, index) => <li key={`${index}-${line}`}>{line}</li>)}
          </ol>
        </section>
      ) : null}

      <SettingsGroup>
        <ReviewRow step={step} rootSteps={rootSteps} issue={issues.gate} asks onChange={onChange} />
        <RunsRow step={step} rootSteps={rootSteps} issue={issues.condition} onChange={onChange} />
        <RememberRow step={step} onChange={onChange} />
      </SettingsGroup>
    </>
  )
}
