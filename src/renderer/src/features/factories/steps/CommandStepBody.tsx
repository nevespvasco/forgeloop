import { Field, NumberField, Switch } from '@/components/Fields'
import { Icon } from '@/components/Icon'
import { MoreOptions } from '@/components/MoreOptions'
import { DEFAULT_COMMAND_TIMEOUT_SEC } from '@/lib/steps'
import { runsOnSummary } from '@/lib/stepSummary'
import { CommandTarget } from '../CommandTarget'
import { RememberSwitch } from './AnswerSettings'
import type { BodyProps } from './bodies'
import { FolderCallout } from './FolderCallout'
import { RunSettings } from './RunSettings'
import { commandResultChanges } from './stepText'

/** A shell command: the text itself is the main thing. It is never templated, so model output can't end up in it. */
export function CommandStepBody({ step, rootSteps, projectPath, issues, onChange }: BodyProps) {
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
      <div className="step-groups">
        <RunSettings step={step} rootSteps={rootSteps} issues={issues} stops="asks" onChange={onChange} />
        <MoreOptions label="If it fails, and its output" changed={commandResultChanges(step)}>
          <Switch
            checked={step.allowFailure ?? false}
            onChange={(allowFailure) => onChange({ ...step, allowFailure: allowFailure || undefined })}
            label="Keep going if it fails"
            description="A later step can read the exit code. Off: a failure stops the run."
          />
          <Field label="Time limit (seconds)" hint="The command and everything it started are stopped after this long.">
            {(id) => (
              <NumberField
                id={id}
                min={1}
                max={3600}
                value={step.timeoutSec ?? DEFAULT_COMMAND_TIMEOUT_SEC}
                onCommit={(timeoutSec) => onChange({ ...step, timeoutSec: timeoutSec === DEFAULT_COMMAND_TIMEOUT_SEC ? undefined : timeoutSec })}
              />
            )}
          </Field>
          <RememberSwitch step={step} onChange={onChange} />
        </MoreOptions>
        <MoreOptions label="Where it runs" changed={[step.target && runsOnSummary(step)]}>
          <CommandTarget step={step} onChange={onChange} />
        </MoreOptions>
      </div>
    </>
  )
}
