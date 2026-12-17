import { Icon } from '@/components/Icon'
import type { BodyProps } from './bodies'
import { ReviewRow } from './commonRows'
import { FolderCallout } from './FolderCallout'
import { SettingsGroup } from './SettingRow'

/**
 * A scan of the project folder by the local code quality server (ADR-0137). There is nothing to write: the next step reads the report
 * as plain text. It never starts the server; set it up once in Settings → Integrations → Code quality.
 */
export function QualityStepBody({ step, rootSteps, issues, onChange }: BodyProps) {
  return (
    <>
      {issues.needsFolder ? <FolderCallout>The scan reads the project folder. Set it on the project, otherwise this step cannot run.</FolderCallout> : null}
      <p className="cmdbox__note">
        <Icon name="shield" size={13} /> Scans the project folder with the local code quality server and passes the findings to the next step as text. It never starts the server: set it up once in Settings → Integrations → Code quality. When nothing is left to fix the output ends with <code>QUALITY_CLEAN</code>, which a loop can stop on.
      </p>
      <SettingsGroup>
        <ReviewRow step={step} rootSteps={rootSteps} issue={issues.gate} asks onChange={onChange} />
      </SettingsGroup>
    </>
  )
}
