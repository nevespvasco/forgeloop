import { Icon } from '@/components/Icon'
import { navigate } from '@/lib/router'
import type { BodyProps } from './bodies'
import { FolderCallout } from './FolderCallout'
import { RunSettings } from './RunSettings'

/**
 * A scan of the project folder by the local code quality server (ADR-0137). There is nothing to write: the next step reads the report
 * as plain text. It never starts the server; set it up once in Settings → Integrations → Code quality.
 */
export function QualityStepBody({ step, rootSteps, issues, onChange }: BodyProps) {
  return (
    <>
      {issues.needsFolder ? <FolderCallout>The scan reads the project folder. Set it on the project, otherwise this step cannot run.</FolderCallout> : null}
      <p className="quiet-line">
        <Icon name="shield" size={14} /> The next step gets the findings as text. This step never starts the code quality server: set it up once in{' '}
        <button type="button" className="link-button" onClick={() => navigate({ page: 'settings', section: 'integrations' })}>Settings → Integrations</button>.
      </p>
      <p className="quiet-line">
        In a loop, stop on <code>QUALITY_CLEAN</code>: the output ends with it when nothing is left to fix.
      </p>
      <div className="step-groups">
        <RunSettings step={step} rootSteps={rootSteps} issues={issues} stops="asks" onChange={onChange} />
      </div>
    </>
  )
}
