import { useState } from 'react'
import { FieldInput, FormField, TagInput } from 'aifactory-ui'
import type { DetectedCommands, EnvView } from '@autopilot/shared/api'
import { KeyStorageNote } from '../settings/KeyStorageNote'
import { ConfirmDialog } from '../../components/ConfirmDialog'
import { Button, ErrorNote, Row, Section, Status } from '../../components/ui'
import { useReportUnsaved } from '../../lib/unsaved'
import type { Tone } from '../../lib/work'
import { Fields, type TabProps } from './shared'

/** The environment files a worktree gets, how the project's app starts, and which scripts a task may run. */
export function EnvironmentTab({ config, patch, env, commands, appSuggestion, onRetry, onSetOverride, onClearOverride }: TabProps & {
  env: EnvView | undefined
  commands: DetectedCommands | undefined
  appSuggestion: { command: string; url: string } | null
  onRetry(): void
  onSetOverride(key: string, value: string): Promise<void>
  onClearOverride(key: string): Promise<void>
}) {
  const [giving, setGiving] = useState<string | undefined>()
  const [forgetting, setForgetting] = useState<string | undefined>()
  const [value, setValue] = useState('')
  const [name, setName] = useState('')
  useReportUnsaved('project', giving !== undefined && (value !== '' || name.trim() !== giving))
  const open = (key: string): void => {
    setGiving(key)
    setName(key)
    setValue('')
  }
  const keys: { name: string; state: string; tone: Tone; own: boolean }[] = env
    ? [
        ...env.missing.filter((k) => !env.overrides.includes(k)).map((k) => ({ name: k, state: 'Missing', tone: 'error' as const, own: false })),
        ...env.suspectedProd.filter((k) => !env.overrides.includes(k) && !env.missing.includes(k)).map((k) => ({ name: k, state: 'Looks like production, not copied', tone: 'warning' as const, own: false })),
        ...env.overrides.map((k) => ({ name: k, state: 'Has its own value', tone: 'success' as const, own: true }))
      ]
    : []
  const found = commands ? [commands.install, commands.lint, commands.typecheck, commands.format, commands.test, commands.build].filter((c): c is string => Boolean(c)) : []
  return (
    <>
      <Section title="Environment files" hint="Autopilot reads the names of your variables, never their values, and copies the files into each worktree." action={env ? <Button onClick={() => open('')}>Give a variable a value</Button> : undefined}>
        {env ? (
          <Row label={env.files.length ? env.files.join(', ') : 'No environment file found'} hint={env.files.length ? `${env.present.length} ${env.present.length === 1 ? 'variable' : 'variables'}${keys.length ? '' : ', all of them copied'}` : undefined} />
        ) : (
          <div className="ap-panel__body"><ErrorNote title="Could not read the environment files" onRetry={onRetry}>Check that the project folder is still there.</ErrorNote></div>
        )}
        {keys.map((k) => (
          <div className="ap-item" key={k.name}>
            <div className="ap-item__text">
              <code className="ap-item__label">{k.name}</code>
              <Status tone={k.tone}>{k.state}</Status>
            </div>
            <div className="ap-item__control">
              {k.own ? <Button variant="danger" onClick={() => setForgetting(k.name)}>Forget…</Button> : null}
              <Button aria-label={`${k.own ? 'Change' : 'Give'} a value: ${k.name}`} onClick={() => open(k.name)}>{k.own ? 'Change' : 'Give a value'}</Button>
            </div>
          </div>
        ))}
        <div className="ap-panel__body">
          <TagInput label="Hosts that mean production" optional value={config.prodHosts} onValueChange={(prodHosts) => patch({ prodHosts })} max={30} splitOnSpace placeholder="prod.example.com" hint="A value that points at one of these is never copied to a worktree." />
        </div>
      </Section>

      <Section title="Run a task's app" hint="Adds Run the app to a task's page, to see what it has done so far. Autopilot's own work never uses it.">
        <div className="ap-panel__body">
          {appSuggestion && !config.app?.command.trim() ? (
            <div className="ap-suggest">
              <span>Found in the project: <code>{appSuggestion.command}</code> on {appSuggestion.url}</span>
              <Button size="sm" onClick={() => patch({ app: appSuggestion })}>Use it</Button>
            </div>
          ) : null}
          <Fields>
            <FormField label="Command that starts the app" hint="Run as a program with its arguments, never through a shell.">
              <FieldInput value={config.app?.command ?? ''} maxLength={500} placeholder={appSuggestion?.command ?? 'npm run dev'} onChange={(e) => patch({ app: { command: e.target.value, url: config.app?.url ?? appSuggestion?.url ?? 'http://localhost:3000' } })} />
            </FormField>
            <FormField label="Address it answers on" hint="Only this computer, like http://localhost:5173.">
              <FieldInput value={config.app?.url ?? ''} maxLength={2000} placeholder={appSuggestion?.url ?? 'http://localhost:3000'} onChange={(e) => patch({ app: { command: config.app?.command ?? '', url: e.target.value } })} />
            </FormField>
          </Fields>
        </div>
      </Section>

      <Section title="Commands a task may run" hint={`Found in ${commands?.source ?? 'package.json'} by what each script runs. A script that writes snapshots, opens a window or never ends is left out; arguments after a listed script are not checked.`}>
        <Row label="Project commands" hint={found.length ? <code>{found.join(' · ')}</code> : 'None found'} />
        <Row label="Test scripts" hint={commands?.extraTests?.length ? <code>{commands.extraTests.join(' · ')}</code> : 'None found'} />
        <Row label="End-to-end tests a change adds or edits" hint={commands?.changedSpecs ? <>Run in every round of checks with <code>{commands.changedSpecs}</code></> : 'Not run: no script is named for end-to-end tests'} />
        <div className="ap-panel__body">
          <Fields>
            <TagInput label="Also allow" optional value={config.testScripts.allow} onValueChange={(allow) => patch({ testScripts: { ...config.testScripts, allow } })} max={12} splitOnSpace placeholder="test:smoke" hint="Scripts in package.json that were not found by themselves." />
            <TagInput label="Never allow" optional value={config.testScripts.block} onValueChange={(block) => patch({ testScripts: { ...config.testScripts, block } })} max={30} splitOnSpace placeholder="test:e2e:prod" hint="Scripts that must not run in a task, for example one that reaches a real environment." />
          </Fields>
        </div>
      </Section>

      <ConfirmDialog
        open={giving !== undefined}
        title={giving ? `A value for ${giving}` : 'Give a variable a value'}
        description="Used only in the worktrees of this project. Kept in your system keychain, never shown again. It is saved at once."
        confirmLabel="Save value"
        onClose={() => setGiving(undefined)}
        onConfirm={async () => {
          if (!name.trim() || !value) throw new Error('Write the name and the value.')
          await onSetOverride(name.trim(), value)
        }}
      >
        {giving === '' ? <FormField label="Variable"><FieldInput value={name} autoComplete="off" spellCheck={false} onChange={(e) => setName(e.target.value)} /></FormField> : null}
        <FormField label="Value"><FieldInput type="password" autoComplete="off" value={value} onChange={(e) => setValue(e.target.value)} /></FormField>
        <KeyStorageNote />
      </ConfirmDialog>
      <ConfirmDialog
        open={forgetting !== undefined}
        title={`Forget the value of ${forgetting ?? ''}?`}
        description="It is removed from your system keychain and cannot be read back. New worktrees go back to what the environment file says."
        confirmLabel="Forget value"
        danger
        onClose={() => setForgetting(undefined)}
        onConfirm={() => (forgetting ? onClearOverride(forgetting) : undefined)}
      />
    </>
  )
}
