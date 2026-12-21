import { useState } from 'react'
import { Button, Disclosure, FieldInput, FieldSelect, FieldTextarea, FormField, Switch, TagInput } from 'aifactory-ui'
import type { DetectedCommands, EnvView, PromotionChoice } from '@autopilot/shared/api'
import type { EditionProjectConfig } from '@autopilot/shared/types'
import { splitList } from '../../lib/setup'
import { Group, TabHead, type TabProps } from './shared'

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)

const EXPERIMENTS = [
  { key: 'leanReviewers', label: 'Give reviewers no skills', text: "Reviewers get none of the project's skills, so every review call reads less. Try it on a few tasks and compare what the reviews find." },
  { key: 'lowEffortBuild', label: 'Build at low effort', text: 'The step that writes the change thinks less and costs less; the checks still judge it.' },
  { key: 'testMap', label: 'Tell the builder which tests cover which files', text: 'A list made by the app from the imports of the existing tests. It adds a little to the prompt.' },
  { key: 'freeSlotWhileChecking', label: 'Start the next task while checks run', text: 'A task that only waits for the checks of its pull request holds no slot, so more tasks can be open at once.' }
] as const

/** What happens after the merge, the environment files of a worktree, and the skills a project may use. */
export function EnvironmentTab({ config, patch, promotions, env, commands, appSuggestion, onSetOverride, onClearOverride }: TabProps & {
  promotions: PromotionChoice[]
  appSuggestion: { command: string; url: string } | null
  env: EnvView | undefined
  commands: DetectedCommands | undefined
  onSetOverride(key: string, value: string): Promise<void>
  onClearOverride(key: string): void
}) {
  const [key, setKey] = useState('')
  const [value, setValue] = useState('')
  const options = [...promotions.map((p) => p.signal), config.promotion].filter((s, i, all) => all.findIndex((o) => same(o, s)) === i)
  return (
    <>
      <TabHead title="Environment">What counts as reaching production, which environment values a task may use, and where skills may come from.</TabHead>
      <Group title="After the merge">
        <FormField label="What shows a change reached production" hint="Read only: Autopilot looks, it never acts on production.">
          <FieldSelect value={JSON.stringify(config.promotion)} onChange={(e) => patch({ promotion: JSON.parse(e.target.value) as EditionProjectConfig['promotion'] })}>
            {options.map((s) => {
              const found = promotions.find((p) => same(p.signal, s))
              return <option key={JSON.stringify(s)} value={JSON.stringify(s)}>{found?.label ?? (s.kind === 'none' ? 'Do not follow it' : s.kind)}{found?.suggested ? ' (suggested)' : ''}</option>
            })}
          </FieldSelect>
        </FormField>
      </Group>

      <Group title="Environment files" hint="Autopilot reads the names of your variables, never their values, and copies the files into each worktree.">
        <TagInput
          label="Hosts that mean production"
          optional
          value={config.prodHosts}
          onValueChange={(prodHosts) => patch({ prodHosts })}
          max={30}
          splitOnSpace
          placeholder="prod.example.com"
          hint="A value that points at one of these is never copied to a worktree."
        />
      </Group>
      {env ? (
        <div className="ap-env">
          <p className="ap-muted">Files found: {env.files.join(', ') || 'none'}.</p>
          {env.missing.length ? <p role="alert">Missing: {env.missing.join(', ')}</p> : null}
          {env.suspectedProd.length ? <p>Look like production, so not copied: {env.suspectedProd.join(', ')}</p> : null}
          {env.overrides.length ? <p>With their own value for the worktree: {env.overrides.join(', ')}</p> : null}
          <Disclosure summary="Give a variable its own value for worktrees">
            <div className="ap-grid ap-grid--inset">
              <FormField label="Variable"><FieldInput value={key} onChange={(e) => setKey(e.target.value)} /></FormField>
              <FormField label="Value used on the worktree" hint="Kept in your system keychain, never shown again."><FieldInput type="password" autoComplete="off" value={value} onChange={(e) => setValue(e.target.value)} /></FormField>
            </div>
            <div className="ap-actions">
              {env.overrides.map((k) => <Button key={k} size="sm" variant="danger" onClick={() => onClearOverride(k)}>Forget {k}</Button>)}
              <Button size="sm" disabled={!key || !value} onClick={() => void onSetOverride(key, value).then(() => { setKey(''); setValue('') })}>Save value</Button>
            </div>
          </Disclosure>
        </div>
      ) : null}
      <Group title="Run a task's app" hint="To see what a task has done so far: the task's page gets a Run the app button that starts this command in the task's worktree. Runs never use it.">
        <FormField label="Command that starts the app" hint="Run as a program with its arguments, never through a shell.">
          <FieldInput value={config.app?.command ?? ''} placeholder={appSuggestion?.command ?? 'npm run dev'} onChange={(e) => patch({ app: { command: e.target.value, url: config.app?.url ?? appSuggestion?.url ?? 'http://localhost:3000' } })} />
        </FormField>
        <FormField label="Address it answers on" hint="Only this computer, like http://localhost:5173.">
          <FieldInput value={config.app?.url ?? ''} placeholder={appSuggestion?.url ?? 'http://localhost:3000'} onChange={(e) => patch({ app: { command: config.app?.command ?? '', url: e.target.value } })} />
        </FormField>
      </Group>
      {appSuggestion && !config.app?.command.trim() ? (
        <div className="ap-actions">
          <span className="ap-muted">Found in the project: {appSuggestion.command} on {appSuggestion.url}</span>
          <Button size="sm" variant="secondary" onClick={() => patch({ app: appSuggestion })}>Use it</Button>
        </div>
      ) : null}

      <Group title="Test scripts a task may run" hint="Found in package.json by what each script runs. A script that writes snapshots, opens a window or never ends is not listed; arguments after a listed script are not checked.">
        <p className="ap-code">Allowed now: {commands?.extraTests?.length ? commands.extraTests.join(' · ') : 'none found'}</p>
        <p className="ap-muted">End-to-end specs a change adds or changes are run by the app in every check round with {commands?.changedSpecs ? <span className="ap-code">{commands.changedSpecs}</span> : 'no script: none of the scripts above is named for end-to-end tests'}.</p>
        <TagInput
          label="Also allow"
          optional
          value={config.testScripts.allow}
          onValueChange={(allow) => patch({ testScripts: { ...config.testScripts, allow } })}
          max={12}
          splitOnSpace
          placeholder="test:smoke"
          hint="Names of scripts in package.json that the words above did not pick."
        />
        <TagInput
          label="Never allow"
          optional
          value={config.testScripts.block}
          onValueChange={(block) => patch({ testScripts: { ...config.testScripts, block } })}
          max={30}
          splitOnSpace
          placeholder="test:e2e:prod"
          hint="Scripts that must not run in a task, for example one that reaches a real environment."
        />
      </Group>

      {commands ? <p className="ap-code">Commands found in {commands.source}: {[commands.install, commands.lint, commands.typecheck, commands.format, commands.test, commands.build].filter(Boolean).join(' · ') || 'none'}</p> : null}

      <Disclosure summary="When a run fails (advanced)">
        <div className="ap-grid ap-grid--inset">
          <div className="ap-row">
            <Switch checked={config.managerActs} aria-label="Let the manager retry a failed run once" onCheckedChange={(on) => patch({ managerActs: on })} />
            <span>When a task's run fails, a cheap model reads what went wrong and, if a step can be told what to change, resumes the run once with that fix before the task is blocked. Off, the task is blocked as before. A second failure always blocks.</span>
          </div>
        </div>
      </Disclosure>

      <Disclosure summary="Heads-ups and checks (advanced)">
        <div className="ap-grid ap-grid--inset">
          <div className="ap-row">
            <Switch checked={config.notify.enabled} aria-label="Tell me how much a task has used" onCheckedChange={(on) => patch({ notify: { ...config.notify, enabled: on } })} />
            <span>Tell me how much a task has used. It is only a heads-up: nothing is ever stopped or failed for tokens or time. You can mute it for one task on its page.</span>
          </div>
          {config.notify.enabled ? (
            <div className="ap-grid">
              <FormField label="Every (million tokens)" hint="0 switches this part off."><FieldInput type="number" min={0} step={0.5} value={config.notify.everyTokens / 1_000_000} onChange={(e) => patch({ notify: { ...config.notify, everyTokens: Math.max(0, Math.round(Number(e.target.value || 0) * 1_000_000)) } })} /></FormField>
              <FormField label="Every (minutes)" hint="0 switches this part off."><FieldInput type="number" min={0} step={5} value={config.notify.everyMinutes} onChange={(e) => patch({ notify: { ...config.notify, everyMinutes: Math.max(0, Math.round(Number(e.target.value || 0))) } })} /></FormField>
            </div>
          ) : null}
          <div className="ap-row">
            <Switch checked={config.modelChecks} aria-label="Let the model choose extra review categories" onCheckedChange={(on) => patch({ modelChecks: on })} />
            <span>Let the model choose extra review categories (security, UI, data, design…). Off, each round checks the project's own commands, the task coverage and the code review, plus what the task's words and the changed files call for. Fewer reviewers means fewer rounds that never settle.</span>
          </div>
          <div className="ap-row">
            <Switch checked={config.e2eWholeSuite} aria-label="Run the whole end-to-end suite when a change to the UI has no spec" onCheckedChange={(on) => patch({ e2eWholeSuite: on })} />
            <span>When a change touches the UI and no end-to-end spec covers it, run the project's whole end-to-end script once per task. Slow (up to 15 minutes), so it is off by default; without it that change is not seen by any end-to-end test.</span>
          </div>
          <div className="ap-row">
            <Switch checked={config.planThenBuild} aria-label="Plan on the strong model, build on the middle one" onCheckedChange={(on) => patch({ planThenBuild: on })} />
            <span>Plan first, build cheaper. A medium or large task gets a short plan from the strongest model (files, decisions, what proves each criterion), and the middle model builds from it. Off, the strongest model builds the task alone. Measure a few tasks before leaving it on.</span>
          </div>
        </div>
      </Disclosure>

      <Disclosure summary="Experiments (not measured yet)">
        <div className="ap-grid ap-grid--inset">
          {EXPERIMENTS.map(({ key, label, text }) => (
            <div className="ap-row" key={key}>
              <Switch checked={config.experiments[key]} aria-label={label} onCheckedChange={(on) => patch({ experiments: { ...config.experiments, [key]: on } })} />
              <span>{text}</span>
            </div>
          ))}
        </div>
      </Disclosure>

      <Disclosure summary="Skills (advanced)">
        <div className="ap-grid ap-grid--inset">
          <FormField label="Allowed skill sources" hint="One per line, as owner/repo@commit with the full commit hash.">
            <FieldTextarea value={config.skillRepos.join('\n')} onChange={(e) => patch({ skillRepos: splitList(e.target.value) })} />
          </FormField>
          <div className="ap-row">
            <Switch checked={config.learnSkills} aria-label="Learn skills from repeated failures" onCheckedChange={(on) => patch({ learnSkills: on })} />
            <span>When the same check fails on three tasks, propose a skill for it as a pull request to the integration branch.</span>
          </div>
        </div>
      </Disclosure>
    </>
  )
}
