import { useState } from 'react'
import { Button, Callout, Disclosure, FieldInput, FieldSelect, FormField, SegmentedControl, Switch, TagInput } from 'aifactory-ui'
import { ShieldAlert } from 'lucide-react'
import { mergeModeOf, parseBounded, setMergeMode, type MergeMode } from '../../lib/setup'
import { Group, TabHead, type TabProps } from './shared'

const MODES = [
  { value: 'approval', label: 'Wait for someone to approve' },
  { value: 'solo', label: 'Merge on its own (solo)' }
]

/** Branches, how a change gets merged, and how many times a failed check is fixed. */
export function MergeTab({ config, patch, branches, onCreateBranch }: TabProps & { branches: string[]; onCreateBranch(name: string): void }) {
  const [newBranch, setNewBranch] = useState('develop')
  const mode = mergeModeOf(config)
  const reviewers = (
    <>
      <TagInput
        label="Reviewers"
        optional
        value={config.reviewers.users}
        onValueChange={(users) => patch({ reviewers: { ...config.reviewers, users } })}
        max={20}
        splitOnSpace
        placeholder="GitHub username"
        hint={mode === 'approval' ? 'People asked to review each pull request. You cannot approve your own, so name someone else.' : 'People asked to take a look. Their approval is not needed.'}
      />
      <TagInput
        label="Review teams"
        optional
        value={config.reviewers.teams}
        onValueChange={(teams) => patch({ reviewers: { ...config.reviewers, teams } })}
        max={10}
        splitOnSpace
        placeholder="Team name"
        hint="Teams of your GitHub organisation asked to review."
      />
    </>
  )
  return (
    <>
      <TabHead title="Branches and merge">Autopilot works on its own branches, opens a pull request into the integration branch and merges it there. It never touches production.</TabHead>
      <Group title="Branches">
        <FormField label="Integration branch" required hint="Where the work lands. Each task starts from it and its pull request goes into it.">
          <FieldSelect value={config.integrationBranch} onChange={(e) => patch({ integrationBranch: e.target.value })}>
            {[...new Set([config.integrationBranch, ...branches])].map((b) => <option key={b} value={b}>{b}</option>)}
          </FieldSelect>
        </FormField>
        <TagInput
          label="Production branches"
          value={config.prodBranches}
          onValueChange={(prodBranches) => patch({ prodBranches })}
          max={10}
          splitOnSpace
          placeholder="Branch name"
          hint="Never changed, pushed to or merged into. For example: main"
        />
      </Group>
      {!branches.includes(config.integrationBranch) ? (
        <div className="ap-row ap-row--end">
          <FormField label="Create the integration branch" hint="Made from the branch you have checked out now.">
            <FieldInput value={newBranch} onChange={(e) => setNewBranch(e.target.value)} />
          </FormField>
          <Button size="sm" onClick={() => onCreateBranch(newBranch)}>Create "{newBranch}"</Button>
        </div>
      ) : null}

      <section className="ap-group" aria-label="How changes get merged">
        <h4>How changes get merged</h4>
        <SegmentedControl aria-label="How changes get merged" options={MODES} value={mode} onValueChange={(next) => patch(setMergeMode(config, next as MergeMode))} />
        <div className="ap-row">
          <Switch checked={config.mergeTrial} aria-label="Trial: say what would be merged, and merge nothing" onCheckedChange={(on) => patch({ mergeTrial: on })} />
          <span>Trial. The gate decides as always and says "Trial: the gate would merge", but merges nothing. Use it to see what it would have done before you let it act.</span>
        </div>
        {mode === 'approval' ? (
          <>
            <p className="ap-muted">A person has to approve the latest commit of the pull request. Until then it waits.</p>
            <div className="ap-grid">{reviewers}</div>
          </>
        ) : (
          <>
            <Callout tone="warning" title="Nobody approves: the checks decide" icon={<ShieldAlert />} className="ap-solo">
              <p>For a project that only you work on. GitHub does not let you approve your own pull request, so Autopilot merges once all of this is true:</p>
              <ul>
                <li>every check is green, and the result is recorded for the latest commit;</li>
                <li>no review asked for changes, and no thread is left open;</li>
                <li>the target is the integration branch, never a production branch.</li>
              </ul>
              <p>If the integration branch asks for a review on GitHub, GitHub will refuse the merge: switch that rule off for it.</p>
            </Callout>
            <Disclosure summary="Also ask someone to take a look (optional)">
              <div className="ap-grid ap-grid--inset">{reviewers}</div>
            </Disclosure>
          </>
        )}
      </section>

      <Group title="When a fix does not work">
        <FormField label="Fix attempts before blocking" required hint="A fix of a failing check, of a review or of a conflict is one attempt. After this many the task is blocked and needs you. From 1 to 10.">
          <FieldInput type="number" inputMode="numeric" min={1} max={10} value={config.maxFixAttempts} onChange={(e) => patch({ maxFixAttempts: parseBounded(e.target.value, 1, 10, config.maxFixAttempts) })} />
        </FormField>
      </Group>
    </>
  )
}
