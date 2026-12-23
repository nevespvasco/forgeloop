import { useEffect, useMemo, useRef, useState } from 'react'
import type { Schedule } from '@shared/domain'
import { api } from '@/api'
import { Button } from '@/components/Button'
import { Field, Segmented, Switch, TextArea, TextInput } from '@/components/Fields'
import { Icon } from '@/components/Icon'
import { Link } from '@/components/Link'
import { formatDateTime, formatFromNow, formatRelative, pluralize } from '@/lib/format'
import { useAsync } from '@/lib/hooks'
import { MAX_INTERVAL_MINUTES, MIN_INTERVAL_MINUTES, validateSchedule } from '@/lib/schedule'
import { countCommandSteps, countDeviceSteps } from '@/lib/steps'
import { useCatalog } from '@/state/catalog'
import { TimePicker } from 'aifactory-ui'
import { Callout } from '@/components/Callout'
import type { SettingsPartProps } from './SafetyPanel'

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
export function ScheduleSettings({ draft: { update }, factory }: SettingsPartProps) {
  const [form, setForm] = useState<Form>(() => toForm(factory.schedule))
  const settings = useCatalog((s) => s.settings.data)
  const updatedAt = factory.updatedAt
  const infos = useAsync(() => api.scheduler.list(), [factory.id, updatedAt])
  const built = useMemo(() => buildSchedule(form), [form])
  const valid = Object.keys(built.problems).length === 0 && !built.inputMissing
  // A disabled schedule can be saved with half-filled fields; an enabled one only when everything is valid.
  const savable = !form.enabled || valid
  // What is stored, in the same normalised shape the form produces: opening the tab must not count as an edit.
  const stored = useRef('')
  stored.current = JSON.stringify(buildSchedule(toForm(factory.schedule)).schedule)

  useEffect(() => {
    if (!savable || JSON.stringify(built.schedule) === stored.current) return
    update((f) => ({ ...f, schedule: built.schedule }))
    // `update` is stable; the effect should fire when the form changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [built, savable])

  const info = infos.data?.find((i) => i.factoryId === factory.id)
  const commands = countCommandSteps(factory.steps) + countDeviceSteps(factory.steps)
  const set = (patch: Partial<Form>): void => setForm((f) => ({ ...f, ...patch }))
  const everyError = form.kind === 'interval' ? built.problems.everyMinutes : undefined
  const atError = form.kind === 'daily' ? built.problems.at : undefined

  const appOff = settings !== null && !settings.schedulerEnabled

  return (
    <>
      <Switch checked={form.enabled} onChange={(enabled) => set({ enabled })} label="Run on a schedule" description="Runs only while Forgeloop is open." />

      {form.enabled ? (
        <>
          {appOff ? (
            <Callout tone="warning" role="status" icon={<Icon name="alert" size={16} />}>
              Scheduled runs are switched off for the whole app. <Link to={{ page: 'settings', section: 'runs' }}>Turn them on in Settings → Runs</Link>.
            </Callout>
          ) : null}
          {commands > 0 && !factory.trustCommands ? (
            <Callout tone="warning" role="status" icon={<Icon name="terminal" size={16} />}>
              This factory has {pluralize(commands, 'command or device step')} and does not trust commands, so a scheduled run will pause at the first one until you approve it.
            </Callout>
          ) : null}

          <div className="field">
            <span className="field__label">Repeat</span>
            <Segmented<Schedule['kind']>
              label="Repeat"
              value={form.kind}
              options={[
                { value: 'daily', label: 'Every day' },
                { value: 'interval', label: 'Every few minutes' }
              ]}
              onChange={(kind) => set({ kind })}
            />
          </div>

          {form.kind === 'interval' ? (
            <Field label="Minutes between runs" error={everyError} hint={`From ${MIN_INTERVAL_MINUTES} to ${MAX_INTERVAL_MINUTES.toLocaleString('en-US')} (one week).`}>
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
            <TimePicker label="Time of day" error={atError} value={form.at || null} onValueChange={(at) => set({ at: at ?? '' })} step={15} hourCycle={24} />
          )}

          <Field label="Task for scheduled runs" error={built.inputMissing ? 'Enter the task each scheduled run should work on.' : undefined} hint="Used instead of the text on the Task tab.">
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
          {!built.inputMissing || !factory.task?.trim() ? null : (
            <div className="row"><Button size="sm" onClick={() => set({ input: factory.task ?? '' })}>Use the text from the Task tab</Button></div>
          )}
          {savable ? null : (
            <p className="schedule__unsaved" role="status">
              <Icon name="alert" size={13} /> Not saved yet: fix the highlighted fields to turn the schedule on.
            </p>
          )}
        </>
      ) : null}

      {form.enabled || info?.lastRunAt ? (
        infos.error && !infos.data ? (
          <p className="field__error" role="alert">
            Could not load when it runs next: {infos.error} <button type="button" className="link-button" onClick={infos.reload}>Try again</button>
          </p>
        ) : (
          <dl className="schedule__facts" aria-label="Schedule status">
            {form.enabled ? (
              <div>
                <dt>Next run</dt>
                <dd>
                  {info?.nextRunAt && !appOff ? (
                    <>
                      <strong>{formatDateTime(info.nextRunAt)}</strong> <span className="faint">({formatFromNow(info.nextRunAt)})</span>
                    </>
                  ) : (
                    <span className="faint">{appOff ? 'Off for the whole app' : savable ? 'Working it out…' : 'Not scheduled'}</span>
                  )}
                </dd>
              </div>
            ) : null}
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
        )
      ) : null}
    </>
  )
}
