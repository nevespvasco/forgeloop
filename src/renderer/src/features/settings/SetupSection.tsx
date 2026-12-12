import { CardHeader } from '@nevespvasco/dark-ui-kit'
import { Callout } from '@/components/Callout'
import { useEffect, type ReactNode } from 'react'
import type { DoctorCheck } from '@shared/domain'
import { Badge } from '@/components/Badge'
import { Button } from '@/components/Button'
import { Field, NumberField, Switch } from '@/components/Fields'
import { EmptyState, ErrorState } from '@/components/EmptyState'
import { Icon, type IconName } from '@/components/Icon'
import { SkeletonBlock } from '@/components/Skeleton'
import { pluralize } from '@/lib/format'
import { INTEGRATION_CHECK_ID } from '@/lib/integrations'
import { navigate } from '@/lib/router'
import { useCatalog } from '@/state/catalog'
import { summarizeChecks, useDoctor } from '@/state/doctor'
import { saveSettings } from '@/state/theme'
import { SetupGuide } from '@nevespvasco/dark-ui-kit'
import { Card } from '@/components/Card'
import { groupChecks, sectionsWithWork } from '@/kit/setup'

const STATUS: Record<DoctorCheck['status'], { icon: IconName; label: string; className: string }> = {
  ok: { icon: 'checkCircle', label: 'OK', className: 'check--ok' },
  warn: { icon: 'alert', label: 'Needs attention', className: 'check--warn' },
  fail: { icon: 'errorCircle', label: 'Problem', className: 'check--fail' }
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
  if (INTEGRATION_CHECK_ID.test(check.id)) return { label: 'Open integrations', run: () => navigate({ page: 'settings', section: 'integrations' }) }
  return undefined
}

/** The setup checklist: what `app.doctor()` found, with the next step for anything that is not OK. */
export function SetupSection() {
  const { checks, state, error, load } = useDoctor()
  const settings = useCatalog((s) => s.settings.data)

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
  const sections = groupChecks(checks)
  const openSections = sectionsWithWork(sections)

  return (
    <div className="setup stack">
      <Card as="section"  aria-label="Setup checklist">
        <div className="setup__head">
          <div>
            <CardHeader title="Setup checklist" />
            <p className="muted" role="status" aria-live="polite">
              {checking
                ? 'Checking…'
                : fail > 0
                  ? `${pluralize(fail, 'problem')} to fix before factories can run.`
                  : warn > 0
                    ? `Ready to run, with ${pluralize(warn, 'suggestion')}.`
                    : 'Everything looks good.'}
            </p>
          </div>
          <Button icon="refresh" loading={checking} onClick={() => void load()}>Re-check</Button>
        </div>
        {state === 'error' ? (
          <Callout tone="danger" role="alert" icon={<Icon name="errorCircle" size={16} />} title="Could not re-check">
{error}
</Callout>
        ) : null}
        <SetupGuide
          className="setup__guide"
          title="Checks"
          aria-busy={checking}
          sections={sections.map((section) => ({
            id: section.id,
            title: section.title,
            items: section.checks.map((check) => {
              // An optional CLI that is not installed is information, not a problem, once another provider can run work.
              const optionalCli = check.id.startsWith('cli:') && check.status === 'warn' && providersOk
              const view = optionalCli ? { ...STATUS.warn, label: 'Not installed' } : STATUS[check.status]
              const action = actionFor(check)
              return {
                id: check.id,
                done: check.status === 'ok',
                label: (
                  <span className={`check ${view.className}`}>
                    <span className="check__title">
                      <strong>{check.label}</strong>
                      {check.status !== 'ok' ? <Badge tone={check.status === 'fail' ? 'error' : optionalCli ? 'neutral' : 'warning'}>{view.label}</Badge> : null}
                    </span>
                    <span className="check__detail">{withCode(check.detail)}</span>
                    {check.fix ? <span className="check__fix"><strong>Fix:</strong> {withCode(check.fix)}</span> : null}
                    {action ? <Button size="sm" onClick={action.run}>{action.label}</Button> : null}
                  </span>
                )
              }
            })
          }))}
          defaultOpenSections={openSections}
          // The checks are the app's findings, not boxes to tick: ticking one changes nothing.
          onItemToggle={() => undefined}
        />
      </Card>

      {settings ? (
        <>
          <Card as="section"  aria-label="Scheduled runs">
            <CardHeader title="Scheduled runs" />
            <Switch
              checked={settings.schedulerEnabled}
              onChange={(schedulerEnabled) => void saveSettings({ schedulerEnabled })}
              label="Run scheduled factories"
              description="Master switch for every factory schedule. Turn it off to pause all of them at once."
              info="Each factory sets its own schedule on its Schedule tab. Scheduled runs only fire while Forgeloop is open, and command steps still need trusted commands or wait for your approval."
            />
          </Card>

          <Card as="section"  aria-label="History">
            <CardHeader title="History" />
            <Field label="Runs kept in history" hint="Oldest runs are pruned beyond this. 0 keeps everything.">
              {(id) => <NumberField id={id} min={0} max={100_000} step={50} value={settings.maxRunsKept} onCommit={(maxRunsKept) => void saveSettings({ maxRunsKept })} />}
            </Field>
          </Card>
        </>
      ) : null}
    </div>
  )
}
