import { AnswerSettings } from './AnswerSettings'
import type { BodyProps } from './bodies'
import { ModelSettings } from './ModelSettings'
import { Instructions, SystemPrompt } from './PromptEditor'
import { RunSettings } from './RunSettings'

/** Only where the instructions need something a person would not guess. */
const HINT: Partial<Record<string, string>> = {
  generate: 'Ask for files in fenced blocks, so you can apply them to the project later.'
}

/** Plan, Generate, Review, Refine, Test, Document, Custom: write the instructions, then adjust the rest if you need to. */
export function ModelStepBody({ step, rootSteps, issues, onChange }: BodyProps) {
  return (
    <>
      <Instructions step={step} rootSteps={rootSteps} issues={issues} hint={HINT[step.kind]} onChange={onChange} />
      <div className="step-groups">
        <RunSettings step={step} rootSteps={rootSteps} issues={issues} stops="model" onChange={onChange} />
        <ModelSettings step={step} systemIssues={issues.system.length} onChange={onChange}>
          <SystemPrompt step={step} rootSteps={rootSteps} issues={issues} onChange={onChange} />
        </ModelSettings>
        <AnswerSettings step={step} onChange={onChange} />
      </div>
    </>
  )
}
