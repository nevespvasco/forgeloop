import { useEffect, type ReactNode } from 'react'
import type { DoctorCheck } from '@shared/domain'
import { Badge } from '@/components/Badge'
import { Button } from '@/components/Button'
import { Card, CardHeader } from '@/components/Card'
import { EmptyState, ErrorState } from '@/components/EmptyState'
import { Field, NumberField, Switch } from '@/components/Fields'
import { Icon, type IconName } from '@/components/Icon'
import { ListRow } from '@/components/ListRow'
import { SkeletonBlock } from '@/components/Skeleton'
import { pluralize } from '@/lib/format'
import { navigate } from '@/lib/router'
import { useCatalog } from '@/state/catalog'
import { summarizeChecks, useDoctor } from '@/state/doctor'
import { saveSettings } from '@/state/theme'
import { Callout } from './Callout'
import { FixNote } from './FixNote'
import { SettingsSection } from './SettingsGate'

/** The doctor's own three states: an icon and a word each (the icon is named, so colour is never the only signal). */
const STATUS: Record<DoctorCheck['status'], { icon: IconName; label: string }> = {
  ok: { icon: 'checkCircle', label: 'OK' },
  warn: { icon: 'alert', label: 'Needs attention' },
  fail: { icon: 'errorCircle', label: 'Problem' }
}

/** Renders `backticked` words as code, so a command name does not show raw backticks. */
function withCode(text: string): ReactNode[] {
  return text.split(/`([^`]+)`/).map((part, index) => (index % 2 === 1 ? <code key={index}>{part}</code> : part))
}

type CheckAction = { label: string; run(): void } | undefined

/** One button per row that is not OK, so the fix is a click and not a sentence about where to click. */
function actionFor(check: DoctorCheck): CheckAction {
  if (check.status === 'ok') return undefined
  if (check.id === 'providers' || check.id === 'default-provider') return { label: 'Open providers', run: () => navigate({ page: 'settings', section: 'providers' }) }
  if (check.id.startsWith('cli:')) return { label: 'Open provider settings', run: () => navigate({ page: 'settings', section: 'providers' }) }
  if (check.id === 'secrets') return { label: 'About secret storage', run: () => navigate({ page: 'settings', section: 'about' }) }
  if (check.id === 'data-dir') return { label: 'Open About', run: () => navigate({ page: 'settings', section: 'about' }) }
  if (/^(github|notion|linear|slack)/i.test(check.id)) return { label: 'Open integrations', run: () => navigate({ page: 'settings', section: 'integrations' }) }
  return undefined
}

/** The setup checklist: what `app.doctor()` found, with the next step for anything that is not OK. */
export function SetupSection() {
  const { checks, state, error, load } = useDoctor()
  const settings = useCatalog((s) => s.settings)
  const loaded = settings.data
  const loadSettings = useCatalog((s) => s.loadSettings)

  useEffect(() => {
    void load()
  }, [load])

  if (state === 'error' && checks.length === 0) {
    return <ErrorState title="Could not run the setup checks" message={error ?? 'Unknown error'} onRetry={() => void load()} />
  }
  if (checks.length === 0 && state !== 'ready') return <SkeletonBlock rows={5} label="Checking your setup" />
  if (checks.length === 0) return <EmptyState compact icon="check" title="No setup checks to show" description="The checks came back empty. Run them again in a moment." />

  const { fail, warn } = summarizeChecks(checks)
  const providersOk = checks.some((c) => c.id === 'providers' && c.status === 'ok')
  const checking = state === 'loading'

  return (
    <SettingsSection className="setup">
      <Card aria-labelledby="setup-heading">
        <CardHeader
          id="setup-heading"
          title="Setup checklist"
          actions={<Button icon="refresh" loading={checking} onClick={() => void load()}>Re-check</Button>}
        />
        <p className="muted" role="status" aria-live="polite">
          {checking
            ? 'Checking…'
            : fail > 0
              ? `${pluralize(fail, 'problem')} to fix before factories can run.`
              : warn > 0
                ? `Ready to run, with ${pluralize(warn, 'suggestion')}.`
                : 'Everything looks good.'}
        </p>
        {state === 'error' ? (
          <Callout tone="error" role="alert" title="Could not re-check">
            {error}
          </Callout>
        ) : null}
        <ul className="setup__list" aria-label="Checks" aria-busy={checking}>
          {checks.map((check) => {
            // An optional CLI that is not installed is information, not a problem, once another provider can run work.
            const optionalCli = check.id.startsWith('cli:') && check.status === 'warn' && providersOk
            const view = optionalCli ? { ...STATUS.warn, label: 'Not installed' } : STATUS[check.status]
            const action = actionFor(check)
            return (
              <ListRow
                key={check.id}
                className="check-row"
                leading={<span className={`check-icon check-icon--${check.status}`} role="img" aria-label={view.label}><Icon name={view.icon} size={18} /></span>}
                title={
                  <span className="check-row__title">
                    <strong>{check.label}</strong>
                    {check.status !== 'ok' ? <Badge tone={check.status === 'fail' ? 'error' : optionalCli ? 'neutral' : 'warning'}>{view.label}</Badge> : null}
                  </span>
                }
                meta={
                  <span className="check-row__body">
                    <span className="muted">{withCode(check.detail)}</span>
                    {check.fix ? <FixNote>{withCode(check.fix)}</FixNote> : null}
                  </span>
                }
                trailing={action ? <Button size="sm" onClick={action.run}>{action.label}</Button> : undefined}
              />
            )
          })}
        </ul>
      </Card>

      {loaded ? (
        <>
          <Card aria-labelledby="scheduler-heading">
            <CardHeader id="scheduler-heading" title="Scheduled runs" />
            <Switch
              checked={loaded.schedulerEnabled}
              onChange={(schedulerEnabled) => void saveSettings({ schedulerEnabled })}
              label="Run scheduled factories"
              description="Master switch for every factory schedule. Turn it off to pause all of them at once."
              info="Each factory sets its own schedule on its Schedule tab. Scheduled runs only fire while Forgeloop is open, and command steps still need trusted commands or wait for your approval."
            />
          </Card>

          <Card aria-labelledby="history-heading">
            <CardHeader id="history-heading" title="History" />
            <Field label="Runs kept in history" hint="Oldest runs are pruned beyond this. 0 keeps everything.">
              {(id) => <NumberField id={id} min={0} max={100_000} step={50} value={loaded.maxRunsKept} onCommit={(maxRunsKept) => void saveSettings({ maxRunsKept })} />}
            </Field>
          </Card>
        </>
      ) : settings.state === 'error' ? (
        <ErrorState compact title="Could not load settings" message={settings.error ?? 'Unknown error'} onRetry={() => void loadSettings()} />
      ) : (
        <SkeletonBlock rows={2} label="Loading settings" />
      )}
    </SettingsSection>
  )
}
