import type { Step } from '@shared/domain'
import { Field, Segmented, Select, Switch, TextInput } from '@/components/Fields'
import { Icon } from '@/components/Icon'
import { MoreOptions } from '@/components/MoreOptions'
import { navigate } from '@/lib/router'
import { afterOpenSummary } from '@/lib/stepSummary'
import { useCatalog } from '@/state/catalog'
import { RememberSwitch } from './AnswerSettings'
import type { BodyProps } from './bodies'
import { FolderCallout } from './FolderCallout'
import { ModelSettings } from './ModelSettings'
import { Instructions, SystemPrompt, TemplateField } from './PromptEditor'
import { RunSettings } from './RunSettings'

type PullRequest = NonNullable<Step['pullRequest']>

const WRITERS: { value: PullRequest['writer']; label: string }[] = [
  { value: 'template', label: 'Fixed text' },
  { value: 'model', label: 'A model' }
]

const text = (value: string): string | undefined => (value.trim() === '' ? undefined : value)

function AfterOpen({ pr, set }: { pr: PullRequest; set(patch: Partial<PullRequest>): void }) {
  const github = useCatalog((s) => s.settings.data?.integrations.github)
  const factories = useCatalog((s) => s.factories.data)
  const after = pr.afterOpen ?? { follow: false, autoFix: false }
  const setAfter = (patch: Partial<typeof after>): void => set({ afterOpen: { ...after, ...patch } })
  const watchOff = !(github?.ci?.watch ?? false)
  const autoFixOff = !(github?.ci?.autoFix ?? false)
  return (
    <>
      <Switch label="Follow its checks" description="While the app is open." checked={after.follow} onChange={(follow) => setAfter({ follow })} />
      {after.follow ? (
        <Switch label="Propose a fix when checks fail" description="Starts a fix run that stops at its approval step. Nothing is applied or pushed without you." checked={after.autoFix} onChange={(autoFix) => setAfter({ autoFix })} />
      ) : null}
      {after.follow && after.autoFix ? (
        <Field label="Fix with">
          {(id) => (
            <Select id={id} value={after.fixFactoryId ?? ''} onChange={(e) => setAfter({ fixFactoryId: e.target.value || undefined })}>
              <option value="">This factory</option>
              {factories.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
            </Select>
          )}
        </Field>
      ) : null}
      {after.follow && (watchOff || (after.autoFix && autoFixOff)) ? (
        <p className="field__hint field__hint--warning" role="status">
          {watchOff ? 'Following checks is off for the whole app, so nothing will be followed.' : 'Automatic fixing is off for the whole app, so checks are followed but no fix starts.'}{' '}
          <button type="button" className="link-button" onClick={() => navigate({ page: 'settings', section: 'integrations' })}>Settings → Integrations</button>
        </p>
      ) : null}
    </>
  )
}

/** Open a pull request: who writes the text is the main choice; branches and what happens afterwards are groups. */
export function PullRequestStepBody({ step, rootSteps, issues, onChange }: BodyProps) {
  const pr: PullRequest = step.pullRequest ?? { writer: 'template', draft: true }
  const set = (patch: Partial<PullRequest>): void => onChange({ ...step, pullRequest: { ...pr, ...patch } })
  const model = pr.writer === 'model'
  return (
    <>
      {issues.needsFolder ? <FolderCallout>It commits and pushes from the project folder. Set it on the project, otherwise this step cannot run.</FolderCallout> : null}
      <p className="quiet-line">
        <Icon name="shield" size={14} /> You always see the repository, branch, files, title and description first. Nothing is committed, pushed or opened until you approve.
      </p>
      <div className="field">
        <span className="field__label">Who writes the title and description</span>
        <div className="step-choice">
          <Segmented label="Who writes the title and description" value={pr.writer} options={WRITERS} onChange={(writer) => set({ writer })} />
        </div>
      </div>
      {model ? (
        <Instructions step={step} rootSteps={rootSteps} issues={issues} hint="The first line of the answer becomes the title, the rest the description." onChange={onChange} />
      ) : (
        <>
          <TemplateField single step={step} rootSteps={rootSteps} issues={issues} lint={issues.prTitle} label="Title" hint="Empty: the title of the issue or note the run started from, otherwise the factory’s name." placeholder="e.g. Fix: {{input}}" value={pr.title ?? ''} onText={(value) => set({ title: text(value) })} />
          <TemplateField step={step} rootSteps={rootSteps} issues={issues} lint={issues.prBody} label="Description" hint="Empty: the previous step’s answer." placeholder="{{previous}}" value={pr.body ?? ''} onText={(value) => set({ body: text(value) })} />
        </>
      )}
      <Switch label="Open as a draft" description="A draft cannot be merged until someone marks it ready." checked={pr.draft} onChange={(draft) => set({ draft })} />
      <div className="step-groups">
        {model ? (
          <ModelSettings step={step} withRole={false} systemIssues={issues.system.length} onChange={onChange}>
            <SystemPrompt step={step} rootSteps={rootSteps} issues={issues} onChange={onChange} />
          </ModelSettings>
        ) : null}
        <MoreOptions label="Branches" changed={[pr.base?.trim() && `Into ${pr.base.trim()}`, pr.branch?.trim() && `Pushes ${pr.branch.trim()} as it is`]}>
          <Field label="Merge into" hint="Empty: the branch the run started from, otherwise the repository’s default branch.">
            {(id) => <TextInput id={id} value={pr.base ?? ''} placeholder="main" spellCheck={false} onChange={(e) => set({ base: text(e.target.value) })} />}
          </Field>
          <Field label="Push this branch instead" hint="An existing local branch, pushed as it is. Empty: the run’s changes are committed to a new one.">
            {(id) => <TextInput id={id} value={pr.branch ?? ''} spellCheck={false} onChange={(e) => set({ branch: text(e.target.value) })} />}
          </Field>
        </MoreOptions>
        <MoreOptions label="After it is opened" changed={[pr.afterOpen?.follow && afterOpenSummary(pr), step.remember && 'Saves its answer to memory']}>
          <AfterOpen pr={pr} set={set} />
          <RememberSwitch step={step} onChange={onChange} />
        </MoreOptions>
        <RunSettings step={step} rootSteps={rootSteps} issues={issues} stops="none" onChange={onChange} />
      </div>
    </>
  )
}
