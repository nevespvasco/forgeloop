import { FieldTextarea, FormField } from 'aifactory-ui'
import { Section, SwitchRow } from '../../components/ui'
import { splitList } from '../../lib/setup'
import type { TabProps } from './shared'

const EXPERIMENTS = [
  { key: 'leanReviewers', label: 'Give reviewers no skills', text: "Every review reads less. Try it on a few tasks and compare what the reviews find." },
  { key: 'lowEffortBuild', label: 'Build at low effort', text: 'The step that writes the change thinks less and costs less; the checks still judge it.' },
  { key: 'testMap', label: 'Tell the builder which tests cover which files', text: 'A list made from the imports of the existing tests. It adds a little to the prompt.' },
  { key: 'freeSlotWhileChecking', label: 'Start the next task while checks run', text: 'A task that only waits for the checks of its pull request holds no slot, so more tasks can be open at once.' }
] as const

/** The fixed path every task follows (ADR-0094), in words. */
const PATH = [
  ['Take the task', 'It is ready and assigned to you.'],
  ['Make a worktree', 'A copy of the project cut from the integration branch, never your own folder.'],
  ['Plan and implement', 'The model is chosen per step.'],
  ['Verify until clean', "The project's own checks, and the reviews the task needs."],
  ['Open the pull request', 'Into the integration branch.'],
  ['Follow the checks', 'Fixed until they are green, or the task is blocked.'],
  ['Merge', 'After an approval, or by itself when nobody approves. Never into production.'],
  ['Write back', 'The state of the task and any new tasks; the worktree is removed.']
] as const

/** What works well as it is: how work is checked, skills, ways of working that are not measured yet, and the path of a task. */
export function AdvancedTab({ config, patch }: TabProps) {
  return (
    <>
      <Section title="How work is done and checked">
        <SwitchRow label="Retry a failed run once" hint="A cheap model reads what went wrong and, if a step can be told what to change, the run goes on once with that fix before the task is blocked. A second failure always blocks." checked={config.managerActs} onChange={(managerActs) => patch({ managerActs })} />
        <SwitchRow label="Let the model add kinds of review" hint="Security, UI, data, design and others. Off, each round has the project's own commands, the task coverage and the code review, plus what the task and the changed files call for." checked={config.modelChecks} onChange={(modelChecks) => patch({ modelChecks })} />
        <SwitchRow label="Run every end-to-end test when a UI change has none" hint="Once per task, up to 15 minutes. Without it that change is not seen by any end-to-end test." checked={config.e2eWholeSuite} onChange={(e2eWholeSuite) => patch({ e2eWholeSuite })} />
        <SwitchRow label="Plan with the strongest model, build with the middle one" hint="For medium and large tasks. Off, the strongest model does both. Measure a few tasks before leaving it on." checked={config.planThenBuild} onChange={(planThenBuild) => patch({ planThenBuild })} />
      </Section>

      <Section title="Skills">
        <SwitchRow label="Propose a skill for a repeated failure" hint="When the same check fails on three tasks, a skill for it is proposed as a pull request into the integration branch." checked={config.learnSkills} onChange={(learnSkills) => patch({ learnSkills })} />
        <div className="ap-panel__body">
          <FormField label="Allowed skill sources" optionalLabel="optional" hint="One per line, as owner/repo@commit with the full commit hash.">
            <FieldTextarea rows={3} spellCheck={false} value={config.skillRepos.join('\n')} onChange={(e) => patch({ skillRepos: e.target.value.endsWith('\n') ? [...splitList(e.target.value), ''] : splitList(e.target.value) })} onBlur={() => patch({ skillRepos: config.skillRepos.filter(Boolean) })} />
          </FormField>
        </div>
      </Section>

      <Section title="Experiments" hint="Ways of working that are not measured yet.">
        {EXPERIMENTS.map(({ key, label, text }) => <SwitchRow key={key} label={label} hint={text} checked={config.experiments[key]} onChange={(on) => patch({ experiments: { ...config.experiments, [key]: on } })} />)}
      </Section>

      <Section title="How a task runs" hint="Every task follows the same path.">
        <ol className="ap-path">
          {PATH.map(([title, text]) => <li key={title}><strong>{title}</strong><span>{text}</span></li>)}
        </ol>
      </Section>
    </>
  )
}
