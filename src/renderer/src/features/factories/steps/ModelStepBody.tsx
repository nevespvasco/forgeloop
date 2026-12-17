import type { BodyProps } from './bodies'
import { FollowUpsRow, ModelRow, RoleRow, QuestionsRow, RememberRow, ReviewRow, RunsRow, SkillsRow } from './commonRows'
import { PromptEditor } from './PromptEditor'
import { SettingsGroup } from './SettingRow'

const INTRO: Record<string, string> = {
  plan: 'What the model is asked to do. It sees your task and project files through the variables.',
  generate: 'What the model is asked to write. Ask for files in fenced blocks so you can apply them later.',
  review: 'What the model should check in the previous output.',
  refine: 'How the model should apply the feedback it receives.',
  test: 'What tests the model should write.',
  document: 'What the model should write up.',
  custom: 'Any instruction. Use the variables to bring in the task, files or earlier answers.'
}

/** Plan, Generate, Review, Refine, Test, Document, Custom: write the instructions, then adjust the rest if you need to. */
export function ModelStepBody({ step, rootSteps, issues, onChange }: BodyProps) {
  return (
    <>
      <PromptEditor step={step} rootSteps={rootSteps} issues={issues} intro={INTRO[step.kind]} onChange={onChange} />
      <SettingsGroup>
        <RoleRow step={step} onChange={onChange} />
        <ModelRow step={step} onChange={onChange} />
        <ReviewRow step={step} rootSteps={rootSteps} issue={issues.gate} onChange={onChange} />
        <RunsRow step={step} rootSteps={rootSteps} issue={issues.condition} onChange={onChange} />
        <SkillsRow step={step} onChange={onChange} />
        <QuestionsRow step={step} onChange={onChange} />
        <FollowUpsRow step={step} onChange={onChange} />
        <RememberRow step={step} onChange={onChange} />
      </SettingsGroup>
    </>
  )
}
