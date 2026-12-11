import type { Step } from '@shared/domain'
import { Button } from '@/components/Button'
import { Checkbox } from '@/components/Checkbox'
import { Field, Segmented, Select } from '@/components/Fields'
import { Icon } from '@/components/Icon'
import { navigate } from '@/lib/router'
import { afterOpenSummary, branchSummary } from '@/lib/stepSummary'
import { useCatalog } from '@/state/catalog'
import type { BodyProps } from './bodies'
import { ModelRow, RememberRow, RunsRow, SkillsRow } from './commonRows'
import { FolderCallout } from './FolderCallout'
import { LintList, PromptEditor } from './PromptEditor'
import { SettingRow, SettingSwitch, SettingsGroup } from './SettingRow'

type PullRequest = NonNullable<Step['pullRequest']>

const WRITERS: { value: PullRequest['writer']; label: string }[] = [
  { value: 'template', label: 'Templates' },
  { value: 'model', label: 'A model (with skills)' }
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
      <div className="fields-stack">
        <Checkbox label="Follow its checks" description="Watches the pull request's checks while the app is open." checked={after.follow} onChange={(follow) => setAfter({ follow })} />
        <Checkbox
          label="Propose a fix when checks fail"
          description="Starts a fix run that stops at its approval step. Nothing is applied or pushed without you."
          checked={after.follow && after.autoFix}
          disabled={!after.follow}
          onChange={(autoFix) => setAfter({ autoFix })}
        />
      </div>
      <Field label="Fix with" hint="The factory that proposes the fix. Default: this factory.">
        {(id) => (
          <Select id={id} value={after.fixFactoryId ?? ''} disabled={!after.follow || !after.autoFix} onChange={(e) => setAfter({ fixFactoryId: e.target.value || undefined })}>
            <option value="">This factory</option>
            {factories.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
          </Select>
        )}
      </Field>
      {after.follow && (watchOff || (after.autoFix && autoFixOff)) ? (
        <p className="field__hint" role="status">
          {watchOff ? 'Following checks is off for the whole app, so nothing will be followed.' : 'Automatic fixing is off for the whole app, so checks are followed but no fix starts.'}{' '}
          <Button variant="link" onClick={() => navigate({ page: 'settings', section: 'integrations' })}>Settings → Integrations</Button>
        </p>
      ) : null}
    </>
  )
}

/** Open a pull request: who writes the text is the main choice; branches and what happens afterwards are rows. */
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
        <span className="field__label">Who writes the title and description?</span>
        <Segmented label="Who writes the title and description" value={pr.writer} options={WRITERS} onChange={(writer) => set({ writer })} />
      </div>
      {model ? (
        <PromptEditor
          step={step}
          rootSteps={rootSteps}
          issues={issues}
          intro="The first line of the answer becomes the title and the rest the description. A skill can bring its own template."
          onChange={onChange}
        />
      ) : (
        <div className="fields-stack">
          <Field label="Title" hint="Default: the title of the item this run started from, otherwise the factory name. Variables like {{previous}} work here.">
            {(id) => (
              <>
                <input id={id} className="input" value={pr.title ?? ''} placeholder="e.g. Fix: {{input}}" onChange={(e) => set({ title: text(e.target.value) })} />
                <LintList issues={issues.prTitle} />
              </>
            )}
          </Field>
          <Field label="Description" hint="Default: the previous step's output.">
            {(id) => (
              <>
                <textarea id={id} className="input input--mono prompt__textarea" rows={5} spellCheck={false} value={pr.body ?? ''} placeholder="{{previous}}" onChange={(e) => set({ body: text(e.target.value) })} />
                <LintList issues={issues.prBody} />
              </>
            )}
          </Field>
        </div>
      )}
      <SettingsGroup>
        <SettingRow icon="branch" label="Branches" value={branchSummary(pr)}>
          <Field label="Merge into" hint="Default: the branch the run started from, otherwise the repository's default branch.">
            {(id) => <input id={id} className="input" value={pr.base ?? ''} placeholder="main" spellCheck={false} onChange={(e) => set({ base: text(e.target.value) })} />}
          </Field>
          <Field label="Push this branch instead" hint="An existing local branch, pushed as it is: nothing is committed. Leave empty to commit the run's changes.">
            {(id) => <input id={id} className="input" value={pr.branch ?? ''} placeholder="(commit the run's changes)" spellCheck={false} onChange={(e) => set({ branch: text(e.target.value) })} />}
          </Field>
        </SettingRow>
        <SettingSwitch icon="eye" label="Open as a draft" value={pr.draft ? 'Draft: cannot be merged until marked ready' : 'Ready for review'} checked={pr.draft} onChange={(draft) => set({ draft })} />
        <SettingRow icon="refresh" label="After opening" value={afterOpenSummary(pr)}>
          <AfterOpen pr={pr} set={set} />
        </SettingRow>
        {model ? <ModelRow step={step} onChange={onChange} /> : null}
        {model ? <SkillsRow step={step} onChange={onChange} /> : null}
        <RunsRow step={step} rootSteps={rootSteps} issue={issues.condition} onChange={onChange} />
        <RememberRow step={step} onChange={onChange} />
      </SettingsGroup>
    </>
  )
}
