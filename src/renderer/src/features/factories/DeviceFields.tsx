import { useEffect, useMemo, type ReactNode } from 'react'
import type { DeviceStepConfig, Gate, Step } from '@shared/domain'
import { deviceConfigIssues, describeDeviceStep } from '@shared/domain-helpers'
import { Button } from '@/components/Button'
import { Field, NumberField, Segmented, Select, Switch } from '@/components/Fields'
import { Icon } from '@/components/Icon'
import { InfoTip } from '@/components/InfoTip'
import { deviceForTarget, deviceOptionLabel, pickableDevices, targetForDevice, withPlatform, withTests, withoutSetting, withoutTests } from '@/lib/deviceStep'
import { isMac } from '@/lib/platform'
import { newDeviceConfig } from '@/lib/steps'
import { useDevices } from '@/state/devices'

const MISSING = '__missing__'
const DEFAULT_TEST_TIMEOUT_SEC = 1200
/** What a newly switched-on screenshot waits: enough for most splash screens. */
const DEFAULT_SCREENSHOT_DELAY_SEC = 3

const PLATFORMS: { value: DeviceStepConfig['platform']; label: string }[] = [
  { value: 'android', label: 'Android' },
  { value: 'ios', label: 'iOS' }
]

interface Props {
  step: Step
  projectPath?: string
  gateOptions: { value: Gate; label: string }[]
  gateHint: Record<Gate, string>
  onChange(step: Step): void
}

/**
 * The editor of a Device step (ADR-0036): pick Android or iOS, pick one of the emulators or simulators this computer has,
 * and switch on the actions you want. Every action starts off; a step with none just gets the device ready.
 */
export function DeviceFields({ step, projectPath, gateOptions, gateHint, onChange }: Props) {
  const config = step.device ?? newDeviceConfig()
  const set = (next: DeviceStepConfig): void => onChange({ ...step, device: next })
  const patch = (changes: Partial<DeviceStepConfig>): void => set({ ...config, ...changes })

  const { devices, state, error, load } = useDevices()
  useEffect(() => {
    if (useDevices.getState().state === 'idle') void load()
  }, [load])

  const issues = useMemo(() => deviceConfigIssues(config), [config])
  const listed = useMemo(() => pickableDevices(devices, config.platform), [devices, config.platform])
  // The rows a driver sends when there is nothing to pick (no SDK, no AVDs, not a Mac): their reason says what to do.
  const unavailable = devices.filter((d) => d.kind === config.platform && d.name === undefined)
  const current = deviceForTarget(config.target, devices)
  const target = config.target
  const needsProject = Boolean(config.install || (config.platform === 'android' ? config.test?.android : config.test?.ios))
  const tests = config.platform === 'android' ? config.test?.android : config.test?.ios
  const summary = describeDeviceStep(config)

  const pick = (id: string): void => {
    if (id === '') return set(withoutSetting(config, 'target'))
    if (id === MISSING) return
    const device = listed.find((d) => d.id === id)
    const next = device ? targetForDevice(device, target) : undefined
    if (next) patch({ target: next })
  }

  return (
    <div className="device-fields">
      {needsProject && !projectPath ? (
        <div className="callout callout--warning" role="alert">
          <Icon name="alert" size={16} />
          <div className="callout__body">
            <div className="callout__title">This step needs a project folder</div>
            Installing an app and running tests use files in the project folder. Choose one on the Context tab.
          </div>
        </div>
      ) : null}

      <div className="field">
        <span className="field__label">Platform</span>
        <Segmented label="Platform" value={config.platform} options={PLATFORMS} onChange={(platform) => set(withPlatform(config, platform))} />
        {config.platform === 'ios' && !isMac ? <p className="field__hint">iOS simulators only run on a Mac. You can set this step up here; it runs on a Mac.</p> : null}
      </div>

      <Field
        label={config.platform === 'ios' ? 'Simulator' : 'Emulator'}
        hint={
          <>
            Only emulators and simulators that already exist are listed. Forgeloop starts it if it is not running, and stops it afterwards only if it started it.{' '}
            <InfoTip topic="device steps" text="Create devices in Android Studio (Device Manager) or Xcode (Window → Devices and Simulators). The step stores the name, so a teammate's computer picks its own copy." />
          </>
        }
        error={!target ? undefined : target.kind !== config.platform ? 'This device does not match the platform. Pick one again.' : undefined}
      >
        {(id) => (
          <div className="device-picker">
            <Select id={id} value={current ? current.id : target ? MISSING : ''} onChange={(e) => pick(e.target.value)} disabled={state === 'loading' && listed.length === 0}>
              <option value="">{state === 'loading' && listed.length === 0 ? 'Looking for devices…' : 'Choose a device…'}</option>
              {target && !current ? (
                <option value={MISSING}>{target.kind === 'android' ? target.avd : target.device} — not found on this computer</option>
              ) : null}
              {listed.map((device) => (
                <option key={device.id} value={device.id} disabled={!device.available}>
                  {deviceOptionLabel(device)}
                </option>
              ))}
            </Select>
            <Button size="sm" variant="ghost" icon="refresh" onClick={() => void load()} disabled={state === 'loading'}>
              Refresh
            </Button>
          </div>
        )}
      </Field>

      {state === 'error' ? (
        <div className="callout callout--error" role="alert">
          <Icon name="errorCircle" size={16} />
          <div className="callout__body">Could not list devices: {error}</div>
        </div>
      ) : null}
      {state !== 'loading' && state !== 'error' && listed.length === 0
        ? unavailable.map((row) => (
            <div className="callout callout--info" role="status" key={row.id}>
              <Icon name="info" size={16} />
              <div className="callout__body">{row.reason ?? 'No devices found.'}</div>
            </div>
          ))
        : null}
      {target && !current && state === 'ready' ? (
        <div className="callout callout--warning" role="status">
          <Icon name="alert" size={16} />
          <div className="callout__body">This computer has no device with that name. Pick one of the listed ones, or create it first.</div>
        </div>
      ) : null}

      {target ? (
        <div className="form-row form-row--switches">
          {target.kind === 'android' ? (
            <Switch
              checked={!target.headless}
              onChange={(show) => patch({ target: { ...target, headless: !show } })}
              label="Show the emulator window"
              description="Off by default: it runs in the background and still takes screenshots."
            />
          ) : null}
          <Switch
            checked={target.keep === 'run'}
            onChange={(keepRunning) => patch({ target: { ...target, keep: keepRunning ? 'run' : 'step' } })}
            label="Keep it for the rest of the run"
            description="Later steps and loops reuse it instead of starting it again. It is stopped when the run ends."
          />
        </div>
      ) : null}
      {target ? (
        <details className="device-advanced">
          <summary>Advanced</summary>
          <div className="form-row">
            <Field label="Start-up time limit (seconds)" hint="How long to wait for the device to finish starting.">
              {(id) => <NumberField id={id} min={10} max={900} value={target.bootTimeoutSec} onCommit={(bootTimeoutSec) => patch({ target: { ...target, bootTimeoutSec } })} />}
            </Field>
            {target.kind === 'android' ? (
              <div className="field">
                <Switch
                  checked={target.coldBoot}
                  onChange={(coldBoot) => patch({ target: { ...target, coldBoot } })}
                  label="Cold boot"
                  description="Ignore the saved snapshot and start fresh. Slower, but clean."
                />
              </div>
            ) : null}
          </div>
        </details>
      ) : null}

      <div className="device-actions" role="group" aria-label="Actions">
        <div className="device-actions__head">
          <span className="field__label">What should it do?</span>
          <span className="field__hint">Everything here is optional. With nothing switched on, the step only gets the device ready for the steps after it.</span>
        </div>

        <ActionBox
          label={config.platform === 'ios' ? 'Install an app' : 'Install an app (APK)'}
          description="Put a build from your project on the device. An earlier step can build it."
          on={Boolean(config.install)}
          onToggle={(on) => (on ? patch({ install: { path: '', reinstall: false, clearData: false } }) : set(withoutSetting(config, 'install')))}
        >
          {config.install ? (
            <>
              <Field label={config.platform === 'ios' ? 'App (.app folder, inside the project)' : 'APK file (inside the project)'} error={issues.installPath}>
                {(id) => (
                  <TextInput
                    id={id}
                    value={config.install?.path ?? ''}
                    placeholder={config.platform === 'ios' ? 'build/Debug-iphonesimulator/MyApp.app' : 'app/build/outputs/apk/debug/app-debug.apk'}
                    invalid={Boolean(issues.installPath)}
                    onChange={(path) => patch({ install: { ...(config.install as NonNullable<DeviceStepConfig['install']>), path } })}
                  />
                )}
              </Field>
              <div className="form-row form-row--switches">
                <Switch
                  checked={config.install.reinstall}
                  onChange={(reinstall) => patch({ install: { ...(config.install as NonNullable<DeviceStepConfig['install']>), reinstall } })}
                  label="Uninstall first"
                  description="Removes the old copy and everything it saved, so the install starts from nothing."
                />
                <Switch
                  checked={config.install.clearData}
                  onChange={(clearData) => patch({ install: { ...(config.install as NonNullable<DeviceStepConfig['install']>), clearData } })}
                  label="Start with no saved data"
                  description={config.platform === 'ios' ? 'iOS clears an app’s data when it is uninstalled, so this uninstalls first.' : 'Clears the app’s data after the install, before it starts.'}
                />
              </div>
            </>
          ) : null}
        </ActionBox>

        <ActionBox
          label="Launch the app"
          description="Start it, so you can see it open or run something against it."
          on={Boolean(config.launch)}
          onToggle={(on) => (on ? patch({ launch: {} }) : set(withoutSetting(config, 'launch')))}
        >
          {config.launch && config.platform === 'android' ? (
            <Field label="Screen to open (optional)" hint="An activity name like .MainActivity. Empty opens the app’s normal start screen." error={issues.activity}>
              {(id) => (
                <TextInput
                  id={id}
                  value={config.launch?.activity ?? ''}
                  placeholder=".MainActivity"
                  invalid={Boolean(issues.activity)}
                  onChange={(activity) => patch({ launch: activity ? { activity } : {} })}
                />
              )}
            </Field>
          ) : null}
        </ActionBox>

        {config.install || config.launch ? (
          <Field
            label={config.platform === 'ios' ? 'Bundle id' : 'Package name'}
            hint={config.platform === 'ios' ? 'Needed to launch the app, like com.example.MyApp.' : 'Needed to launch the app, like com.example.myapp.'}
            error={issues.appId}
          >
            {(id) => <TextInput id={id} value={config.appId ?? ''} placeholder="com.example.app" invalid={Boolean(issues.appId)} onChange={(appId) => (appId ? patch({ appId }) : set(withoutSetting(config, 'appId')))} />}
          </Field>
        ) : null}

        <ActionBox
          label="Open a link"
          description="Open a web page or an app deep link on the device."
          on={Boolean(config.openUrl)}
          onToggle={(on) => (on ? patch({ openUrl: { url: '' } }) : set(withoutSetting(config, 'openUrl')))}
        >
          {config.openUrl ? (
            <Field label="Link" error={issues.url}>
              {(id) => <TextInput id={id} value={config.openUrl?.url ?? ''} placeholder="https://example.com or myapp://home" invalid={Boolean(issues.url)} onChange={(url) => patch({ openUrl: { url } })} />}
            </Field>
          ) : null}
        </ActionBox>

        <ActionBox
          label="Run UI tests"
          description={config.platform === 'ios' ? 'Runs xcodebuild test on this simulator.' : 'Runs your Gradle connected tests on this emulator.'}
          on={Boolean(tests)}
          onToggle={(on) => set(on ? withTests(config) : withoutTests(config))}
        >
          {config.platform === 'android' && config.test?.android ? (
            <div className="form-row">
              <Field label="Gradle module" error={issues.module}>
                {(id) => (
                  <TextInput id={id} value={config.test?.android?.module ?? ''} placeholder="app" invalid={Boolean(issues.module)} onChange={(module) => patch({ test: { ...config.test, android: { ...(config.test?.android as NonNullable<NonNullable<DeviceStepConfig['test']>['android']>), module } } })} />
                )}
              </Field>
              <Field label="Gradle task" error={issues.task}>
                {(id) => (
                  <TextInput id={id} value={config.test?.android?.task ?? ''} placeholder="connectedDebugAndroidTest" invalid={Boolean(issues.task)} onChange={(task) => patch({ test: { ...config.test, android: { ...(config.test?.android as NonNullable<NonNullable<DeviceStepConfig['test']>['android']>), task } } })} />
                )}
              </Field>
            </div>
          ) : null}
          {config.platform === 'ios' && config.test?.ios ? (
            <>
              <Field label="Xcode workspace or project (inside the project)" error={issues.container}>
                {(id) => (
                  <TextInput id={id} value={config.test?.ios?.container ?? ''} placeholder="MyApp.xcworkspace" invalid={Boolean(issues.container)} onChange={(container) => patch({ test: { ...config.test, ios: { ...(config.test?.ios as NonNullable<NonNullable<DeviceStepConfig['test']>['ios']>), container } } })} />
                )}
              </Field>
              <div className="form-row">
                <Field label="Scheme" error={issues.scheme}>
                  {(id) => (
                    <TextInput id={id} value={config.test?.ios?.scheme ?? ''} placeholder="MyApp" invalid={Boolean(issues.scheme)} onChange={(scheme) => patch({ test: { ...config.test, ios: { ...(config.test?.ios as NonNullable<NonNullable<DeviceStepConfig['test']>['ios']>), scheme } } })} />
                  )}
                </Field>
                <Field label="Test plan (optional)" error={issues.testPlan}>
                  {(id) => (
                    <TextInput
                      id={id}
                      value={config.test?.ios?.testPlan ?? ''}
                      invalid={Boolean(issues.testPlan)}
                      onChange={(testPlan) => {
                        const ios = config.test?.ios as NonNullable<NonNullable<DeviceStepConfig['test']>['ios']>
                        const { testPlan: _old, ...rest } = ios
                        patch({ test: { ...config.test, ios: testPlan ? { ...rest, testPlan } : rest } })
                      }}
                    />
                  )}
                </Field>
              </div>
            </>
          ) : null}
          {tests ? (
            <div className="form-row">
              <Field label="Time limit (seconds)" hint={`The tests are stopped after this long. Default ${DEFAULT_TEST_TIMEOUT_SEC}.`}>
                {(id) => (
                  <NumberField
                    id={id}
                    min={1}
                    max={3600}
                    value={step.timeoutSec ?? DEFAULT_TEST_TIMEOUT_SEC}
                    onCommit={(timeoutSec) => onChange({ ...step, timeoutSec: timeoutSec === DEFAULT_TEST_TIMEOUT_SEC ? undefined : timeoutSec })}
                  />
                )}
              </Field>
              <div className="field">
                <Switch
                  checked={step.allowFailure ?? false}
                  onChange={(allowFailure) => onChange({ ...step, allowFailure: allowFailure || undefined })}
                  label="Failing tests do not stop the run"
                  description="A later step can read the result, for a test and fix loop."
                />
              </div>
            </div>
          ) : null}
        </ActionBox>

        <ActionBox
          label="Take a screenshot"
          description="Saved with the run, also when something failed, so you can see the screen."
          on={config.screenshot}
          // A launched app usually shows a splash screen first, so a new screenshot waits a little; set 0 to take it at once.
          onToggle={(screenshot) => (screenshot ? patch({ screenshot, screenshotDelaySec: config.screenshotDelaySec ?? DEFAULT_SCREENSHOT_DELAY_SEC }) : set({ ...withoutSetting(config, 'screenshotDelaySec'), screenshot }))}
        >
          {config.screenshot ? (
            <Field label="Wait before the screenshot (seconds)" hint="Gives the app time to get past its splash screen. 0 takes it right away.">
              {(id) => (
                <NumberField
                  id={id}
                  min={0}
                  max={120}
                  value={config.screenshotDelaySec ?? 0}
                  onCommit={(delay) => (delay === 0 ? set(withoutSetting(config, 'screenshotDelaySec')) : patch({ screenshotDelaySec: delay }))}
                />
              )}
            </Field>
          ) : null}
        </ActionBox>
      </div>

      <div className="field">
        <span className="field__label">Approval gate</span>
        <Segmented label="Approval gate" value={step.gate} options={gateOptions} onChange={(gate) => onChange({ ...step, gate })} />
        <p className="field__hint">
          {step.gate === 'none' ? 'This step still asks before it runs, unless this factory trusts commands (Design tab → Safety and budget). It installs and runs your project’s code.' : gateHint[step.gate]}
        </p>
      </div>

      <div className="device-summary" aria-label="What this step will do">
        <span className="field__label">When it runs</span>
        <ol>
          {summary.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ol>
      </div>
    </div>
  )
}

function ActionBox({ label, description, on, onToggle, children }: { label: string; description: string; on: boolean; onToggle(on: boolean): void; children?: ReactNode }) {
  return (
    <div className={`device-action${on ? ' device-action--on' : ''}`}>
      <Switch checked={on} onChange={onToggle} label={label} description={description} />
      {on && children ? <div className="device-action__body">{children}</div> : null}
    </div>
  )
}

function TextInput({ id, value, placeholder, invalid, onChange }: { id: string; value: string; placeholder?: string; invalid?: boolean; onChange(value: string): void }) {
  return (
    <input
      id={id}
      className="input input--mono"
      type="text"
      spellCheck={false}
      autoComplete="off"
      value={value}
      placeholder={placeholder}
      aria-invalid={invalid ? true : undefined}
      onChange={(e) => onChange(e.target.value)}
    />
  )
}
