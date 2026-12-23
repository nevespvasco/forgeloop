import { useState } from 'react'
import { Callout, FieldInput, FieldSelect, FormField, SegmentedControl, TagInput } from 'aifactory-ui'
import { ShieldAlert } from 'lucide-react'
import type { PromotionChoice } from '@autopilot/shared/api'
import type { EditionProjectConfig } from '@autopilot/shared/types'
import { Button, ErrorNote, Section, SwitchRow } from '../../components/ui'
import { errorText } from '../../hooks'
import { mergeModeOf, setMergeMode, type MergeMode } from '../../lib/setup'
import { Fields, type TabProps } from './shared'

const MODES = [
  { value: 'approval', label: 'A person approves' },
  { value: 'solo', label: 'Nobody: the checks decide' }
]
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)

/** Branches, who approves a merge, who is asked to look, and how production is followed. */
export function MergeTab({ config, patch, branches, promotions, onCreateBranch }: TabProps & { branches: string[]; promotions: PromotionChoice[]; onCreateBranch(name: string): Promise<void> }) {
  const mode = mergeModeOf(config)
  const signals = [...promotions.map((p) => p.signal), config.promotion].filter((s, i, all) => all.findIndex((o) => same(o, s)) === i)
  return (
    <>
      <Section title="Branches" hint="Autopilot works on its own branches, opens a pull request into the integration branch and merges it there. It never touches production.">
        <div className="ap-panel__body">
          <Fields>
            <FormField label="Integration branch" required hint="Each task starts from it, and its pull request goes into it.">
              <FieldSelect value={config.integrationBranch} onChange={(e) => patch({ integrationBranch: e.target.value })}>
                {[...new Set([config.integrationBranch, ...branches])].map((b) => <option key={b} value={b}>{b}{branches.includes(b) ? '' : ' (does not exist yet)'}</option>)}
              </FieldSelect>
            </FormField>
            <TagInput label="Production branches" value={config.prodBranches} onValueChange={(prodBranches) => patch({ prodBranches })} max={10} splitOnSpace placeholder="Branch name" hint="Never changed, pushed to or merged into." />
          </Fields>
          {branches.includes(config.integrationBranch) ? null : <CreateBranch key={config.integrationBranch} suggested={config.integrationBranch} onCreate={onCreateBranch} />}
        </div>
      </Section>

      <Section title="Who approves a merge">
        <div className="ap-panel__body">
          <SegmentedControl aria-label="Who approves a merge" options={MODES} value={mode} onValueChange={(next) => patch(setMergeMode(config, next as MergeMode))} />
          {mode === 'approval' ? (
            <p>A person has to approve the latest commit of the pull request. Until then it waits.</p>
          ) : (
            <Callout tone="warning" title="Nobody approves: the checks decide" icon={<ShieldAlert />} className="ap-solo">
              <p>For a project that only you work on. GitHub does not let you approve your own pull request, so Autopilot merges once all of this is true:</p>
              <ul>
                <li>every check is green, and the result is recorded for the latest commit;</li>
                <li>no review asked for changes, and no thread is left open;</li>
                <li>the target is the integration branch, never a production branch.</li>
              </ul>
              <p>If the integration branch asks for a review on GitHub, GitHub will refuse the merge: switch that rule off for it.</p>
            </Callout>
          )}
          <Fields>
            <TagInput
              label="Reviewers"
              optional={mode === 'solo'}
              value={config.reviewers.users}
              onValueChange={(users) => patch({ reviewers: { ...config.reviewers, users } })}
              max={20}
              splitOnSpace
              placeholder="GitHub username"
              hint={mode === 'approval' ? 'Asked to review each pull request. You cannot approve your own, so name someone else.' : 'Asked to take a look. Their approval is not needed.'}
            />
            <TagInput label="Review teams" optional value={config.reviewers.teams} onValueChange={(teams) => patch({ reviewers: { ...config.reviewers, teams } })} max={10} splitOnSpace placeholder="Team name" hint="Teams of your GitHub organisation." />
          </Fields>
        </div>
        <SwitchRow label="Trial: merge nothing" hint={'Everything is decided as always and each pull request says "Trial: the gate would merge", but nothing is merged. Use it to see what it would do before you let it act.'} checked={config.mergeTrial} onChange={(mergeTrial) => patch({ mergeTrial })} />
      </Section>

      <Section title="After the merge">
        <div className="ap-panel__body">
          <FormField label="What shows a change reached production" hint="Read only: Autopilot looks, it never acts on production.">
            <FieldSelect value={JSON.stringify(config.promotion)} onChange={(e) => patch({ promotion: JSON.parse(e.target.value) as EditionProjectConfig['promotion'] })}>
              {signals.map((s) => {
                const found = promotions.find((p) => same(p.signal, s))
                return <option key={JSON.stringify(s)} value={JSON.stringify(s)}>{found?.label ?? (s.kind === 'none' ? 'Do not follow it' : s.kind)}{found?.suggested ? ' (suggested)' : ''}</option>
              })}
            </FieldSelect>
          </FormField>
        </div>
      </Section>
    </>
  )
}

function CreateBranch({ suggested, onCreate }: { suggested: string; onCreate(name: string): Promise<void> }) {
  const [name, setName] = useState(suggested)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | undefined>()
  const create = async (): Promise<void> => {
    setBusy(true)
    setProblem(undefined)
    try {
      await onCreate(name.trim())
    } catch (error) {
      setProblem(errorText(error))
      setBusy(false)
    }
  }
  return (
    <div className="ap-create">
      <div className="ap-create__row">
        <FormField label="Create the integration branch" hint="Made from the branch you have checked out now, and pushed to GitHub when the folder has a remote.">
          <FieldInput value={name} onChange={(e) => setName(e.target.value)} />
        </FormField>
        <Button loading={busy} disabled={!name.trim()} onClick={() => void create()}>Create branch</Button>
      </div>
      {problem ? <ErrorNote>{problem}</ErrorNote> : null}
    </div>
  )
}
