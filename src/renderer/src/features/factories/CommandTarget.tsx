import { useEffect, useMemo } from 'react'
import type { Step } from '@shared/domain'
import { Button } from '@/components/Button'
import { Field, Select, Switch } from '@/components/Fields'
import { InfoTip } from '@/components/InfoTip'
import { deviceOptionLabel, targetChoice, targetForChoice } from '@/lib/deviceStep'
import { withoutKey } from '@/lib/steps'
import { useDevices } from '@/state/devices'

const BROWSERS = [
  { id: 'browser:chromium', label: 'Chromium' },
  { id: 'browser:firefox', label: 'Firefox' },
  { id: 'browser:webkit', label: 'WebKit' }
]

/**
 * "Run on" for a command step (ADR-0035): this computer, a browser, or one of the emulators and simulators this computer has.
 * The command text is untouched; the target only changes what Forgeloop prepares first and which environment the command gets.
 */
export function CommandTarget({ step, onChange }: { step: Step; onChange(step: Step): void }) {
  const { devices, state, error, load } = useDevices()
  useEffect(() => {
    if (useDevices.getState().state === 'idle') void load()
  }, [load])

  const target = step.target
  const choice = useMemo(() => targetChoice(target, devices), [target, devices])
  const named = devices.filter((d) => d.name !== undefined)
  const android = named.filter((d) => d.kind === 'android')
  const ios = named.filter((d) => d.kind === 'ios')

  const pick = (value: string): void => {
    if (value === '') return onChange(withoutKey(step, 'target'))
    const next = targetForChoice(value, devices, target)
    if (next) onChange({ ...step, target: next })
  }

  return (
    <>
      <Field
        label="Run on"
        error={state === 'error' ? `Could not list devices: ${error}` : undefined}
        hint={
          <>
            Forgeloop gets the device ready after you approve, then runs the command with its details in the environment (<code>ANDROID_SERIAL</code>, <code>SIMULATOR_UDID</code>, <code>FORGELOOP_BROWSER</code>).{' '}
            <InfoTip topic="device targets" text="The command text stays exactly what you wrote. To install, launch, test and screenshot without writing commands, use a Device step instead." />
          </>
        }
      >
        {(id) => (
          <div className="device-picker">
            <Select id={id} value={choice.value} onChange={(e) => pick(e.target.value)}>
              <option value="">This computer</option>
              {choice.missing && target && target.kind !== 'browser' ? <option value="__missing__">{target.kind === 'android' ? target.avd : target.device} — not found on this computer</option> : null}
              <optgroup label="Browser">
                {BROWSERS.map((b) => (
                  <option key={b.id} value={b.id}>{b.label}</option>
                ))}
              </optgroup>
              {android.length > 0 ? (
                <optgroup label="Android emulator">
                  {android.map((d) => (
                    <option key={d.id} value={d.id} disabled={!d.available}>{deviceOptionLabel(d)}</option>
                  ))}
                </optgroup>
              ) : null}
              {ios.length > 0 ? (
                <optgroup label="iOS simulator">
                  {ios.map((d) => (
                    <option key={d.id} value={d.id} disabled={!d.available}>{deviceOptionLabel(d)}</option>
                  ))}
                </optgroup>
              ) : null}
            </Select>
            <Button size="sm" variant="ghost" icon="refresh" onClick={() => void load()} disabled={state === 'loading'}>
              Refresh
            </Button>
          </div>
        )}
      </Field>
      {target ? (
        <div className="form-row form-row--switches">
          {target.kind !== 'ios' ? (
            <Switch
              checked={!target.headless}
              onChange={(show) => onChange({ ...step, target: { ...target, headless: !show } })}
              label={target.kind === 'browser' ? 'Show the browser window' : 'Show the emulator window'}
              description="Off by default: it runs in the background."
            />
          ) : null}
          {target.kind !== 'browser' ? (
            <Switch
              checked={target.keep === 'run'}
              onChange={(keepRunning) => onChange({ ...step, target: { ...target, keep: keepRunning ? 'run' : 'step' } })}
              label="Keep it for the rest of the run"
              description="Later steps reuse it instead of starting it again."
            />
          ) : null}
        </div>
      ) : null}
    </>
  )
}
