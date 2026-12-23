import { useEffect, type ReactNode } from 'react'
import type { DoctorCheck } from '@shared/domain'
import { Badge } from '@/components/Badge'
import { Button } from '@/components/Button'
import { Callout } from '@/components/Callout'
import { ErrorState } from '@/components/EmptyState'
import { Icon, type IconName } from '@/components/Icon'
import { MoreOptions } from '@/components/MoreOptions'
import { SettingsBlock } from '@/components/SettingsList'
import { SkeletonBlock } from '@/components/Skeleton'
import { groupChecks } from '@/kit/setup'
import { pluralize } from '@/lib/format'
import { INTEGRATION_CHECK_ID } from '@/lib/integrations'
import { navigate, type SettingsSection } from '@/lib/router'
import { useDoctor } from '@/state/doctor'
import { DATA_BLOCK_ID } from './DataBlock'

const STATUS_ICON: Record<DoctorCheck['status'], IconName> = { ok: 'checkCircle', warn: 'alert', fail: 'errorCircle' }

/** Renders `backticked` words as code, so a command name does not show raw backticks. */
function withCode(text: string): ReactNode[] {
  return text.split(/`([^`]+)`/).map((part, index) => (index % 2 === 1 ? <code key={index}>{part}</code> : part))
}

const open = (label: string, section: SettingsSection) => ({ label, run: () => navigate({ page: 'settings', section }) })

/** One button per problem the app can take someone to; the rest (install git, a keyring) say what to do in words. */
function actionFor({ id }: DoctorCheck): { label: string; run(): void } | undefined {
  if (id === 'providers' || id === 'default-provider' || id.startsWith('cli:')) return open('Open providers', 'providers')
  if (INTEGRATION_CHECK_ID.test(id)) return open('Open integrations', 'integrations')
  // These two are explained further down this same page, so the button goes there.
  if (id === 'secrets' || id === 'data-dir') return { label: 'Show details', run: () => document.getElementById(DATA_BLOCK_ID)?.scrollIntoView({ behavior: 'smooth', block: 'start' }) }
  return undefined
}

function CheckRow({ check, optional = false }: { check: DoctorCheck; optional?: boolean }) {
  const action = check.status === 'ok' ? undefined : actionFor(check)
  return (
    <li className={`check check--${optional ? 'optional' : check.status}`}>
      <Icon name={optional ? 'circle' : STATUS_ICON[check.status]} size={16} className="check__icon" />
      <div className="check__body">
        <span className="check__title">
          {check.label}
          {check.status === 'ok' ? <span className="sr-only">OK</span> : <Badge tone={optional ? 'neutral' : check.status === 'fail' ? 'error' : 'warning'}>{optional ? 'Not installed' : check.status === 'fail' ? 'Problem' : 'Suggestion'}</Badge>}
        </span>
        <p className="check__detail">{withCode(check.detail)}</p>
        {check.fix ? <p className="check__fix">{withCode(check.fix)}</p> : null}
      </div>
      {action ? <Button size="sm" onClick={action.run}>{action.label}</Button> : null}
    </li>
  )
}

/** The setup checklist (`app.doctor()`): one line when all is well, otherwise each problem with what fixes it. */
export function SetupBlock() {
  const { checks, state, error, load } = useDoctor()
  useEffect(() => {
    void load()
  }, [load])

  const checking = state === 'loading' || state === 'idle'
  const providersOk = checks.some((c) => c.id === 'providers' && c.status === 'ok')
  // A command-line tool that is not installed is information, not a problem, once another provider can run work.
  const isOptional = (c: DoctorCheck): boolean => c.id.startsWith('cli:') && c.status === 'warn' && providersOk
  const problems = checks.filter((c) => c.status !== 'ok' && !isOptional(c))
  const failures = problems.filter((c) => c.status === 'fail').length
  const missing = checks.filter(isOptional).length

  return (
    <SettingsBlock title="Setup" action={<Button size="sm" icon="refresh" loading={checking} onClick={() => void load()}>Check again</Button>}>
      {checks.length === 0 ? (
        state === 'error' ? (
          <ErrorState compact title="Could not run the setup checks" message={error ?? 'Unknown error'} onRetry={() => void load()} />
        ) : checking ? (
          <SkeletonBlock rows={2} label="Checking your setup" />
        ) : (
          <p className="muted">The checks came back empty. Check again in a moment.</p>
        )
      ) : (
        <>
          {state === 'error' ? (
            <Callout tone="danger" role="alert" icon={<Icon name="errorCircle" size={16} />} title="Could not check again">{error}</Callout>
          ) : null}
          <p className="setup-status" role="status" aria-live="polite">
            <Icon name={failures > 0 ? 'errorCircle' : problems.length > 0 ? 'alert' : 'checkCircle'} size={16} className={`setup-status__icon setup-status__icon--${failures > 0 ? 'fail' : problems.length > 0 ? 'warn' : 'ok'}`} />
            {failures > 0 ? `${pluralize(failures, 'problem')} to fix before factories can run.` : problems.length > 0 ? `Ready to run, with ${pluralize(problems.length, 'suggestion')}.` : 'Everything is ready.'}
          </p>
          {problems.length > 0 ? <ul className="checks">{problems.map((check) => <CheckRow key={check.id} check={check} />)}</ul> : null}
          <MoreOptions label="All checks" changed={[missing > 0 && `${pluralize(missing, 'tool')} not installed`]}>
            {groupChecks(checks).map((group) => (
              <div key={group.id}>
                <h3 className="settings-group-title">{group.title}</h3>
                <ul className="checks">{group.checks.map((check) => <CheckRow key={check.id} check={check} optional={isOptional(check)} />)}</ul>
              </div>
            ))}
          </MoreOptions>
        </>
      )}
    </SettingsBlock>
  )
}
