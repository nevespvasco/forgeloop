import { Icon } from '@/components/Icon'
import { Field, NumberField } from '@/components/Fields'
import { DEFAULT_COMMAND_TIMEOUT_SEC } from '@/lib/steps'
import { runsOnSummary, timeLimitSummary } from '@/lib/stepSummary'
import { CommandTarget } from '../CommandTarget'
import type { BodyProps } from './bodies'
import { RememberRow, ReviewRow, RunsRow } from './commonRows'
import { FolderCallout } from './FolderCallout'
import { SettingRow, SettingSwitch, SettingsGroup } from './SettingRow'

/** A shell command: the text itself is the main thing. It is never templated, so model output can't end up in it. */
export function CommandStepBody({ step, rootSteps, projectPath, issues, onChange }: BodyProps) {
  const seconds = step.timeoutSec ?? DEFAULT_COMMAND_TIMEOUT_SEC
  return (
    <>
      {issues.needsFolder ? <FolderCallout>Commands run in the project folder. Set it on the project, otherwise this step cannot run.</FolderCallout> : null}
      <div className="cmdbox">
        <label className="cmdbox__box">
          <span className="cmdbox__prompt" aria-hidden="true">$</span>
          <textarea
            className="cmdbox__input"
            aria-label="Command"
            aria-invalid={issues.command ? true : undefined}
            rows={Math.min(8, Math.max(2, (step.command ?? '').split('\n').length))}
            spellCheck={false}
            placeholder="npm test"
            value={step.command ?? ''}
            onChange={(e) => onChange({ ...step, command: e.target.value })}
          />
        </label>
        {issues.command ? <p className="field__error" role="alert">{issues.command}</p> : null}
        <p className="cmdbox__note">
          <Icon name="shield" size={13} /> Runs with <code>sh -c</code> in {projectPath ?? 'the project folder'}. <code>{'{{…}}'}</code> is never replaced, so model output can never end up in a shell command.
        </p>
      </div>
      <SettingsGroup>
        <SettingRow icon="terminal" label="Runs on" value={runsOnSummary(step)}>
          <CommandTarget step={step} onChange={onChange} />
        </SettingRow>
        <ReviewRow step={step} rootSteps={rootSteps} issue={issues.gate} asks onChange={onChange} />
        <SettingRow icon="clock" label="Time limit" value={`Stopped after ${timeLimitSummary(seconds)}`}>
          <Field label="Seconds" hint={`The process group is killed after this long. Default ${DEFAULT_COMMAND_TIMEOUT_SEC}.`}>
            {(id) => (
              <NumberField
                id={id}
                min={1}
                max={3600}
                value={seconds}
                onCommit={(timeoutSec) => onChange({ ...step, timeoutSec: timeoutSec === DEFAULT_COMMAND_TIMEOUT_SEC ? undefined : timeoutSec })}
              />
            )}
          </Field>
        </SettingRow>
        <SettingSwitch
          icon="alert"
          label="If it fails"
          value={step.allowFailure ? 'Keeps going; a later step can read the exit code' : 'Stops the run'}
          checked={step.allowFailure ?? false}
          onChange={(allowFailure) => onChange({ ...step, allowFailure: allowFailure || undefined })}
        />
        <RunsRow step={step} rootSteps={rootSteps} issue={issues.condition} onChange={onChange} />
        <RememberRow step={step} onChange={onChange} />
      </SettingsGroup>
    </>
  )
}
