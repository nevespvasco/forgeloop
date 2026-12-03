import { useEffect } from 'react'
import type { DoctorCheck } from '@shared/domain'
import { Badge } from '@/components/Badge'
import { Button } from '@/components/Button'
import { ErrorState } from '@/components/EmptyState'
import { Icon, type IconName } from '@/components/Icon'
import { SkeletonBlock } from '@/components/Skeleton'
import { pluralize } from '@/lib/format'
import { navigate } from '@/lib/router'
import { summarizeChecks, useDoctor } from '@/state/doctor'

const STATUS: Record<DoctorCheck['status'], { icon: IconName; label: string; className: string }> = {
  ok: { icon: 'checkCircle', label: 'OK', className: 'check--ok' },
  warn: { icon: 'alert', label: 'Needs attention', className: 'check--warn' },
  fail: { icon: 'errorCircle', label: 'Problem', className: 'check--fail' }
}

/** The setup checklist: what `app.doctor()` found, with the next step for anything that is not OK. */
export function SetupSection() {
  const { checks, state, error, load } = useDoctor()

  useEffect(() => {
    void load()
  }, [load])

  if (state === 'error' && checks.length === 0) {
    return <ErrorState title="Could not run the setup checks" message={error ?? 'Unknown error'} onRetry={() => void load()} />
  }
  if (checks.length === 0) return <SkeletonBlock rows={5} label="Checking your setup" />

  const { fail, warn } = summarizeChecks(checks)
  const checking = state === 'loading'

  return (
    <div className="setup stack">
      <section className="card" aria-labelledby="setup-heading">
        <div className="setup__head">
          <div>
            <h2 id="setup-heading" className="design__heading">Setup checklist</h2>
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
          <div className="callout callout--error" role="alert">
            <Icon name="errorCircle" size={16} />
            <div className="callout__body"><div className="callout__title">Could not re-check</div>{error}</div>
          </div>
        ) : null}
        <ul className="setup__list" aria-label="Checks" aria-busy={checking}>
          {checks.map((check) => {
            const view = STATUS[check.status]
            return (
              <li key={check.id} className={`check ${view.className}`}>
                <span className="check__icon" role="img" aria-label={view.label}><Icon name={view.icon} size={18} /></span>
                <div className="check__body">
                  <div className="check__title">
                    <strong>{check.label}</strong>
                    {check.status !== 'ok' ? <Badge tone={check.status === 'fail' ? 'error' : 'warning'}>{view.label}</Badge> : null}
                  </div>
                  <p className="check__detail">{check.detail}</p>
                  {check.fix ? (
                    <p className="check__fix"><Icon name="arrowRightSmall" size={13} /> <span><strong>Fix:</strong> {check.fix}</span></p>
                  ) : null}
                  {check.id.includes('provider') && check.status !== 'ok' ? (
                    <Button size="sm" onClick={() => navigate({ page: 'settings', section: 'providers' })}>Open providers</Button>
                  ) : null}
                  {/^(github|notion)/i.test(check.id) && check.status !== 'ok' ? (
                    <Button size="sm" onClick={() => navigate({ page: 'settings', section: 'integrations' })}>Open integrations</Button>
                  ) : null}
                </div>
              </li>
            )
          })}
        </ul>
      </section>
    </div>
  )
}
