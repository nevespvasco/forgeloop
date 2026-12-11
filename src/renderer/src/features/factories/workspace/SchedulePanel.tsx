import { useEffect, useMemo, useRef, useState } from 'react'
import type { Schedule } from '@shared/domain'
import { api } from '@/api'
import { ErrorState } from '@/components/EmptyState'
import { SkeletonBlock } from '@/components/Skeleton'
import { Field, Segmented, Switch, TextArea, TextInput } from '@/components/Fields'
import { Icon } from '@/components/Icon'
import { Link } from '@/components/Link'
import { formatDateTime, formatRelative } from '@/lib/format'
import { useAsync } from '@/lib/hooks'
import { describeSchedule, MAX_INTERVAL_MINUTES, MIN_INTERVAL_MINUTES, validateSchedule } from '@/lib/schedule'
import { countCommandSteps, countDeviceSteps } from '@/lib/steps'
import { useCatalog } from '@/state/catalog'
import type { FactoryDraft } from '../useFactoryDraft'
import { CardHeader } from '@nevespvasco/dark-ui-kit'
import { Card } from '@/components/Card'

interface Form {
  enabled: boolean
  kind: Schedule['kind']
  everyMinutes: string
  at: string
  input: string
}

function toForm(schedule: Schedule | undefined): Form {
  return {
    enabled: schedule?.enabled ?? false,
    kind: schedule?.kind ?? 'daily',
    everyMinutes: schedule?.everyMinutes !== undefined ? String(schedule.everyMinutes) : '60',
    at: schedule?.at ?? '09:00',
    input: schedule?.input ?? ''
  }
}

const parseMinutes = (text: string): number | undefined => (text.trim() === '' ? undefined : Number(text))

/** Only what is valid is saved: an invalid field never reaches the factory, so autosave can never produce a schedule the engine rejects. */
function buildSchedule(form: Form): { schedule: Schedule; problems: ReturnType<typeof validateSchedule>; inputMissing: boolean } {
  const everyMinutes = parseMinutes(form.everyMinutes)
  const problems = validateSchedule({ kind: form.kind, everyMinutes, at: form.at })
  const inputMissing = form.enabled && form.input.trim() === ''
  const schedule: Schedule = {
    enabled: form.enabled,
    kind: form.kind,
    ...(form.kind === 'interval' && !problems.everyMinutes && everyMinutes !== undefined ? { everyMinutes } : {}),
    ...(form.kind === 'daily' && !problems.at ? { at: form.at } : {}),
    input: form.input
  }
  return { schedule, problems, inputMissing }
}

/** Per-factory schedule: when, what task, and when it last ran / will run next. */
export function SchedulePanel({ draft }: { draft: FactoryDraft }) {
  const { factory, update } = draft
  const [form, setForm] = useState<Form>(() => toForm(factory?.schedule))
  const settings = useCatalog((s) => s.settings.data)
  const updatedAt = factory?.updatedAt
  const infos = useAsync(() => api.scheduler.list(), [factory?.id, updatedAt])
  const built = useMemo(() => buildSchedule(form), [form])
  const valid = Object.keys(built.problems).length === 0 && !built.inputMissing
  // A disabled schedule can be saved with half-filled fields; an enabled one only when everything is valid.
  const savable = !form.enabled || valid
  // What is stored, in the same normalised shape the form produces: opening the tab must not count as an edit.
  const stored = useRef('')
  stored.current = JSON.stringify(buildSchedule(toForm(factory?.schedule)).schedule)

  useEffect(() => {
    if (!savable || JSON.stringify(built.schedule) === stored.current) return
    update((f) => ({ ...f, schedule: built.schedule }))
    // `update` is stable; the effect should fire when the form changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [built, savable])

  if (!factory) return null
  const info = infos.data?.find((i) => i.factoryId === factory.id)
  const commands = countCommandSteps(factory.steps) + countDeviceSteps(factory.steps)
  const set = (patch: Partial<Form>): void => setForm((f) => ({ ...f, ...patch }))
  const everyError = form.kind === 'interval' ? built.problems.everyMinutes : undefined
  const atError = form.kind === 'daily' ? built.problems.at : undefined

  return (
    <>
      <div className="schedule">
        <Card as="section" className="schedule__form" aria-label="Schedule">
          <CardHeader icon={<Icon name="clock" size={18} />} title="Schedule" description="Run this factory by itself, at a time or at an interval." />
          <div className="callout callout--info" role="note">
            <Icon name="info" size={16} />
            <div className="callout__body">
              Runs only while Forgeloop is open; command and device steps still need trusted commands or wait for approval.
            </div>
          </div>

          {settings && !settings.schedulerEnabled ? (
            <div className="callout callout--warning" role="status">
              <Icon name="alert" size={16} />
              <div className="callout__body">
                Scheduled runs are switched off for the whole app. <Link to={{ page: 'settings', section: 'general' }}>Turn them on in Settings</Link>.
              </div>
            </div>
          ) : null}
          {commands > 0 && !factory.trustCommands ? (
            <div className="callout callout--warning" role="status">
              <Icon name="terminal" size={16} />
              <div className="callout__body">
                This factory has {commands} command or device step{commands === 1 ? '' : 's'} and does not trust commands, so a scheduled run will pause at the first one until you approve it.
              </div>
            </div>
          ) : null}

          <Switch
            checked={form.enabled}
            onChange={(enabled) => set({ enabled })}
            label="Run on a schedule"
            description={form.enabled ? describeSchedule(built.schedule) : 'Off: this factory only runs when you start it.'}
          />

          <div className="field">
            <span className="field__label">Repeat</span>
            <Segmented<Schedule['kind']>
              label="Repeat"
              value={form.kind}
              options={[
                { value: 'daily', label: 'Daily at a time' },
                { value: 'interval', label: 'Every N minutes' }
              ]}
              onChange={(kind) => set({ kind })}
            />
          </div>

          {form.kind === 'interval' ? (
            <Field label="Minutes between runs" error={everyError} hint={`Whole minutes, ${MIN_INTERVAL_MINUTES} to ${MAX_INTERVAL_MINUTES.toLocaleString('en-US')} (one week).`}>
              {(id) => (
                <TextInput
                  id={id}
                  className="input--number"
                  inputMode="numeric"
                  value={form.everyMinutes}
                  aria-invalid={everyError ? true : undefined}
                  onChange={(e) => set({ everyMinutes: e.target.value })}
                />
              )}
            </Field>
          ) : (
            <Field label="Time of day" error={atError} hint="Local time, 24-hour HH:MM.">
              {(id) => (
                <TextInput
                  id={id}
                  className="input--number"
                  type="time"
                  value={form.at}
                  aria-invalid={atError ? true : undefined}
                  onChange={(e) => set({ at: e.target.value })}
                />
              )}
            </Field>
          )}

          <Field
            label="Task"
            error={built.inputMissing ? 'Enter the task each scheduled run should work on.' : undefined}
            hint="Used as the task text for every scheduled run, exactly as if you had typed it on the Task tab."
          >
            {(id) => (
              <TextArea
                id={id}
                
                rows={4}
                value={form.input}
                placeholder={factory.inputHint || 'Describe the task…'}
                aria-invalid={built.inputMissing ? true : undefined}
                onChange={(e) => set({ input: e.target.value })}
              />
            )}
          </Field>

          {!savable ? (
            <p className="schedule__unsaved" role="status">
              <Icon name="alert" size={13} /> Not saved yet: fix the highlighted fields to turn the schedule on.
            </p>
          ) : null}
        </Card>

        <Card as="section" className="schedule__status" aria-labelledby="schedule-status-heading">
          <h2 id="schedule-status-heading" className="design__heading">Status</h2>
          {infos.error && !infos.data ? (
            <ErrorState compact title="Could not load schedule status" message={infos.error} onRetry={infos.reload} />
          ) : infos.loading && !infos.data ? (
            <SkeletonBlock rows={3} label="Loading schedule status" />
          ) : (
            <dl className="schedule__facts">
              <div>
                <dt>Next run</dt>
                <dd>
                  {info?.nextRunAt ? (
                    <>
                      <strong>{formatDateTime(info.nextRunAt)}</strong> <span className="faint">({inFuture(info.nextRunAt)})</span>
                    </>
                  ) : (
                    <span className="faint">{!form.enabled ? 'Not scheduled' : settings && !settings.schedulerEnabled ? 'Scheduler is off' : 'Saving…'}</span>
                  )}
                </dd>
              </div>
              <div>
                <dt>Last scheduled run</dt>
                <dd>
                  {info?.lastRunAt ? (
                    <>
                      {info.lastRunId ? <Link to={{ page: 'factory', id: factory.id, tab: 'task', runId: info.lastRunId }}>{formatDateTime(info.lastRunAt)}</Link> : formatDateTime(info.lastRunAt)}{' '}
                      <span className="faint">({formatRelative(info.lastRunAt)})</span>
                    </>
                  ) : (
                    <span className="faint">Never</span>
                  )}
                </dd>
              </div>
            </dl>
          )}
        </Card>
      </div>
    </>
  )
}

function inFuture(ts: number, now = Date.now()): string {
  const minutes = Math.max(0, Math.round((ts - now) / 60_000))
  if (minutes < 1) return 'in under a minute'
  if (minutes < 60) return `in ${minutes} min`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `in ${hours} h ${minutes % 60 ? `${minutes % 60} min` : ''}`.trim()
  return `in ${Math.floor(hours / 24)} d`
}
