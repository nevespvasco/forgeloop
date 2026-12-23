import type { DeviceStepConfig } from '@shared/domain'
import { appRunOf, appPlatformsOf, describeAppRun, deviceStepNeedsProject } from '@shared/domain-helpers'
import { Field, NumberField, Switch } from '@/components/Fields'
import { MoreOptions } from '@/components/MoreOptions'
import { withApp } from '@/lib/deviceStep'
import { newWebConfig } from '@/lib/steps'
import { timeLimitSummary } from '@/lib/stepSummary'
import { RunAppEditor } from '@/features/projects/RunAppEditor'
import { RememberSwitch } from './AnswerSettings'
import type { BodyProps } from './bodies'
import { FolderCallout } from './FolderCallout'
import { RunSettings } from './RunSettings'

const DEFAULT_TEST_TIMEOUT_SEC = 1200

/**
 * The editor of a "Run the app" step (ADR-0036, ADR-0065): tick where it runs (web, Android, iOS), then set up each one.
 * Every action starts off; a mobile platform with none just gets the device ready for the steps after it.
 */
export function DeviceStepBody({ step, rootSteps, projectPath, issues, onChange }: BodyProps) {
  const app = appRunOf(step) ?? { web: newWebConfig() }
  const platforms = appPlatformsOf(app)
  const wantsFolder = Boolean(app.web) || (['android', 'ios'] as const).some((platform) => app[platform] && deviceStepNeedsProject({ ...(app[platform] as DeviceStepConfig), platform }))
  const anyTests = platforms.some((platform) => (platform === 'android' ? app.android?.test?.android : platform === 'ios' ? app.ios?.test?.ios : undefined))
  const summary = describeAppRun(app)
  const customTime = anyTests && step.timeoutSec !== undefined && step.timeoutSec !== DEFAULT_TEST_TIMEOUT_SEC

  return (
    <>
      {wantsFolder && !projectPath ? <FolderCallout>Starting the web app and installing or testing a mobile app use the project folder. Set it on the project.</FolderCallout> : null}

      <RunAppEditor app={app} projectPath={projectPath} tests onChange={(next) => onChange(withApp(step, next))} />

      {summary.length > 0 ? (
        <section className="device-block" aria-label="What this step will do">
          <h4 className="field__label">What this step will do</h4>
          <ol className="plan">
            {summary.map((line, index) => <li key={`${index}-${line}`}>{line}</li>)}
          </ol>
        </section>
      ) : null}

      <div className="step-groups">
        <RunSettings step={step} rootSteps={rootSteps} issues={issues} stops="asks" onChange={onChange} />
        <MoreOptions
          label={anyTests ? 'If tests fail, and its output' : 'Its output'}
          changed={[anyTests && step.allowFailure && 'Keeps going if tests fail', customTime && `Tests stopped after ${timeLimitSummary(step.timeoutSec ?? 0)}`, step.remember && 'Saves its output to memory']}
        >
          {anyTests ? (
            <>
              <Switch checked={step.allowFailure ?? false} onChange={(allowFailure) => onChange({ ...step, allowFailure: allowFailure || undefined })} label="Keep going if tests fail" description="A later step can read the result, for a test and fix loop." />
              <Field label="Time limit for the tests (seconds)">
                {(id) => <NumberField id={id} min={1} max={3600} value={step.timeoutSec ?? DEFAULT_TEST_TIMEOUT_SEC} onCommit={(timeoutSec) => onChange({ ...step, timeoutSec: timeoutSec === DEFAULT_TEST_TIMEOUT_SEC ? undefined : timeoutSec })} />}
              </Field>
            </>
          ) : null}
          <RememberSwitch step={step} onChange={onChange} />
        </MoreOptions>
      </div>
    </>
  )
}
