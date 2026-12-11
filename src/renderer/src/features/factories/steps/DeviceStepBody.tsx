import { useEffect, useMemo, type ReactNode } from 'react'
import type { AppPlatform, AppRunConfig, DeviceStepConfig } from '@shared/domain'
import { appPlatformsOf, appRunOf, describeAppRun, deviceConfigIssues, deviceStepNeedsProject } from '@shared/domain-helpers'
import { Button } from '@/components/Button'
import { Field, NumberField, Select } from '@/components/Fields'
import { Icon } from '@/components/Icon'
import { deviceForTarget, deviceOptionLabel, pickableDevices, targetForDevice, withApp, withPlatformOn, withTests, withoutSetting, withoutTests } from '@/lib/deviceStep'
import { isMac } from '@/lib/platform'
import { newWebConfig } from '@/lib/steps'
import { useDevices } from '@/state/devices'
import type { BodyProps } from './bodies'
import { RememberRow, ReviewRow, RunsRow } from './commonRows'
import { Check } from './Check'
import { FolderCallout } from './FolderCallout'
import { SettingRow, SettingsGroup } from './SettingRow'
import { WebFields } from './WebRunFields'

const MISSING = '__missing__'
const DEFAULT_TEST_TIMEOUT_SEC = 1200
/** What a newly switched-on screenshot waits: enough for most splash screens. */
const DEFAULT_SCREENSHOT_DELAY_SEC = 3

const PLATFORMS: { value: AppPlatform; label: string; description: string }[] = [
  { value: 'web', label: 'Web', description: 'Start the dev server, open the page in your browser, and take a screenshot.' },
  { value: 'android', label: 'Android', description: 'Start an emulator, then install, launch, test or take a screenshot.' },
  { value: 'ios', label: 'iOS', description: 'Start a simulator (Mac only), then install, launch, test or take a screenshot.' }
]

type AndroidTest = NonNullable<NonNullable<DeviceStepConfig['test']>['android']>
type IosTest = NonNullable<NonNullable<DeviceStepConfig['test']>['ios']>

/**
 * The editor of a "Run the app" step (ADR-0036, ADR-0065): tick where it runs (web, Android, iOS), then set up each one.
 * Every action starts off; a mobile platform with none just gets the device ready for the steps after it.
 */
export function DeviceStepBody({ step, rootSteps, projectPath, issues, onChange }: BodyProps) {
  const app = appRunOf(step) ?? { web: newWebConfig() }
  const platforms = appPlatformsOf(app)
  const wantsFolder = Boolean(app.web) || (['android', 'ios'] as const).some((platform) => app[platform] && deviceStepNeedsProject({ ...(app[platform] as DeviceStepConfig), platform }))
  const anyTests = (['android', 'ios'] as const).some((platform) => (platform === 'android' ? app.android?.test?.android : app.ios?.test?.ios))
  const summary = describeAppRun(app)

  return (
    <>
      {wantsFolder && !projectPath ? <FolderCallout>Starting the web app and installing or testing a mobile app use the project folder. Set it on the project.</FolderCallout> : null}

      <RunAppEditor app={app} projectPath={projectPath} tests onChange={(next) => onChange(withApp(step, next))} />

      {anyTests ? (
        <section className="device-block" aria-label="Tests">
          <h4 className="device-block__title">Tests</h4>
          <Field label="Time limit (seconds)" hint={`The tests are stopped after this long. Default ${DEFAULT_TEST_TIMEOUT_SEC}.`}>
            {(id) => <NumberField id={id} min={1} max={3600} value={step.timeoutSec ?? DEFAULT_TEST_TIMEOUT_SEC} onCommit={(timeoutSec) => onChange({ ...step, timeoutSec: timeoutSec === DEFAULT_TEST_TIMEOUT_SEC ? undefined : timeoutSec })} />}
          </Field>
          <Check label="Failing tests do not stop the run" description="A later step can read the result, for a test and fix loop." checked={step.allowFailure ?? false} onChange={(allowFailure) => onChange({ ...step, allowFailure: allowFailure || undefined })} />
        </section>
      ) : null}

      {summary.length > 0 ? (
        <section className="device-block" aria-label="What this step will do">
          <ol className="plan" aria-label="What this step will do">
            {summary.map((line, index) => <li key={`${index}-${line}`}>{line}</li>)}
          </ol>
        </section>
      ) : null}

      <SettingsGroup>
        <ReviewRow step={step} asks onChange={onChange} />
        <RunsRow step={step} rootSteps={rootSteps} issue={issues.condition} onChange={onChange} />
        <RememberRow step={step} onChange={onChange} />
      </SettingsGroup>
    </>
  )
}

/** Where the app runs and how each platform is set up. The step editor and the project's Run app dialog share it. */
export function RunAppEditor({ app, projectPath, tests, onChange }: { app: AppRunConfig; projectPath: string | undefined; tests: boolean; onChange(next: AppRunConfig): void }) {
  const platforms = appPlatformsOf(app)
  return (
    <>
      <section className="device-block" aria-label="Where it runs">
        <h4 className="device-block__title">Where should it run?</h4>
        <p className="device-block__lead">Choose one or more. They run one after the other: web, then Android, then iOS.</p>
        <ul className="actions">
          {PLATFORMS.map((platform) => (
            <li key={platform.value} className={`action${app[platform.value] ? ' action--on' : ''}`}>
              <Check label={platform.label} description={platform.description} checked={Boolean(app[platform.value])} onChange={(on) => onChange(withPlatformOn(app, platform.value, on))} />
            </li>
          ))}
        </ul>
        {platforms.length === 0 ? <p className="field__hint" role="status">Nothing is ticked, so this step has nothing to run.</p> : null}
      </section>

      {app.web ? <WebFields config={app.web} projectPath={projectPath} onChange={(web) => onChange({ ...app, web })} /> : null}
      {(['android', 'ios'] as const).map((platform) => {
        const config = app[platform]
        if (!config) return null
        return <MobileFields key={platform} platform={platform} config={{ ...config, platform }} onConfig={(next) => onChange({ ...app, [platform]: next })} tests={tests} />
      })}

    </>
  )
}

interface MobileProps {
  platform: 'android' | 'ios'
  config: DeviceStepConfig
  /** Offer "Run UI tests". The project's Run app does not run tests. */
  tests: boolean
  onConfig(next: DeviceStepConfig): void
}

/** The emulator or simulator of one mobile platform, and what to do on it. */
function MobileFields({ config, tests: offerTests, onConfig }: MobileProps) {
  const set = onConfig
  const patch = (changes: Partial<DeviceStepConfig>): void => set({ ...config, ...changes })

  const { devices, state, error, load } = useDevices()
  useEffect(() => {
    if (useDevices.getState().state === 'idle') void load()
  }, [load])

  const problems = useMemo(() => deviceConfigIssues(config), [config])
  const listed = useMemo(() => pickableDevices(devices, config.platform), [devices, config.platform])
  // The rows a driver sends when there is nothing to pick (no SDK, no AVDs, not a Mac): their reason says what to do.
  const unavailable = devices.filter((d) => d.kind === config.platform && d.name === undefined)
  const current = deviceForTarget(config.target, devices)
  const target = config.target
  const tests = config.platform === 'android' ? config.test?.android : config.test?.ios
  const android = config.platform === 'android'

  const pick = (id: string): void => {
    if (id === '') return set(withoutSetting(config, 'target'))
    if (id === MISSING) return
    const device = listed.find((d) => d.id === id)
    const next = device ? targetForDevice(device, target) : undefined
    if (next) patch({ target: next })
  }
  const setAndroidTest = (changes: Partial<AndroidTest>): void => patch({ test: { ...config.test, android: { ...(config.test?.android as AndroidTest), ...changes } } })
  const setIosTest = (changes: Partial<IosTest>): void => patch({ test: { ...config.test, ios: { ...(config.test?.ios as IosTest), ...changes } } })

  return (
    <>
      <section className="device-block" aria-label={android ? 'Android' : 'iOS'}>
        <h4 className="device-block__title">{android ? 'Android' : 'iOS'}</h4>
        {config.platform === 'ios' && !isMac ? <p className="field__hint">iOS simulators only run on a Mac. You can set this step up here; it runs on a Mac.</p> : null}
        <Field
          label={config.platform === 'ios' ? 'Simulator' : 'Emulator'}
          hint="Only emulators and simulators that already exist are listed. Forgeloop starts it if it is not running, and stops it afterwards only if it started it."
          info="Create devices in Android Studio (Device Manager) or Xcode (Window → Devices and Simulators). The step stores the name, so a teammate's computer picks its own copy."
          error={target && target.kind !== config.platform ? 'This device does not match the platform. Pick one again.' : undefined}
        >
          {(id) => (
            <div className="picker-row">
              <Select id={id} value={current ? current.id : target ? MISSING : ''} onChange={(e) => pick(e.target.value)} disabled={state === 'loading' && listed.length === 0}>
                <option value="">{state === 'loading' && listed.length === 0 ? 'Looking for devices…' : 'Choose a device…'}</option>
                {target && !current ? <option value={MISSING}>{target.kind === 'android' ? target.avd : target.device} — not found on this computer</option> : null}
                {listed.map((device) => (
                  <option key={device.id} value={device.id} disabled={!device.available}>{deviceOptionLabel(device)}</option>
                ))}
              </Select>
              <Button size="sm" variant="ghost" icon="refresh" onClick={() => void load()} loading={state === 'loading'}>Refresh</Button>
            </div>
          )}
        </Field>
        {state === 'error' ? (
          <div className="callout callout--error" role="alert"><Icon name="errorCircle" size={16} /><div className="callout__body">Could not list devices: {error}</div></div>
        ) : null}
        {state !== 'loading' && state !== 'error' && listed.length === 0
          ? unavailable.map((row) => (
              <div className="callout callout--info" role="status" key={row.id}><Icon name="info" size={16} /><div className="callout__body">{row.reason ?? 'No devices found.'}</div></div>
            ))
          : null}
        {target && !current && state === 'ready' ? (
          <div className="callout callout--warning" role="status"><Icon name="alert" size={16} /><div className="callout__body">This computer has no device with that name. Pick one of the listed ones, or create it first.</div></div>
        ) : null}
      </section>

      <section className="device-block" aria-label="What it should do">
        <h4 className="device-block__title">What should it do?</h4>
        <p className="device-block__lead">Everything here is optional. With nothing ticked, the step only gets the device ready for the steps after it.</p>
        <ul className="actions">
          <Action
            label={config.platform === 'ios' ? 'Install an app' : 'Install an app (APK)'}
            description="Put a build from your project on the device. An earlier step can build it."
            on={Boolean(config.install)}
            onToggle={(on) => (on ? patch({ install: { path: '', reinstall: false, clearData: false } }) : set(withoutSetting(config, 'install')))}
          >
            {config.install ? (
              <>
                <Field label={config.platform === 'ios' ? 'App (.app folder, inside the project)' : 'APK file (inside the project)'} error={problems.installPath}>
                  {(id) => <TextInput id={id} value={config.install?.path ?? ''} placeholder={config.platform === 'ios' ? 'build/Debug-iphonesimulator/MyApp.app' : 'app/build/outputs/apk/debug/app-debug.apk'} invalid={Boolean(problems.installPath)} onChange={(path) => patch({ install: { ...(config.install as NonNullable<DeviceStepConfig['install']>), path } })} />}
                </Field>
                <Check label="Uninstall first" description="Removes the old copy and everything it saved, so the install starts from nothing." checked={config.install.reinstall} onChange={(reinstall) => patch({ install: { ...(config.install as NonNullable<DeviceStepConfig['install']>), reinstall } })} />
                <Check label="Start with no saved data" description={config.platform === 'ios' ? 'iOS clears an app’s data when it is uninstalled, so this uninstalls first.' : 'Clears the app’s data after the install, before it starts.'} checked={config.install.clearData} onChange={(clearData) => patch({ install: { ...(config.install as NonNullable<DeviceStepConfig['install']>), clearData } })} />
              </>
            ) : null}
          </Action>
          <Action label="Launch the app" description="Start it, so you can see it open or run something against it." on={Boolean(config.launch)} onToggle={(on) => (on ? patch({ launch: {} }) : set(withoutSetting(config, 'launch')))}>
            {config.launch && android ? (
              <Field label="Screen to open (optional)" hint="An activity name like .MainActivity. Empty opens the app’s normal start screen." error={problems.activity}>
                {(id) => <TextInput id={id} value={config.launch?.activity ?? ''} placeholder=".MainActivity" invalid={Boolean(problems.activity)} onChange={(activity) => patch({ launch: activity ? { activity } : {} })} />}
              </Field>
            ) : null}
          </Action>
          {config.install || config.launch ? (
            <li className="action action--inline">
              <Field label={config.platform === 'ios' ? 'Bundle id' : 'Package name'} hint={config.platform === 'ios' ? 'Needed to launch the app, like com.example.MyApp.' : 'Needed to launch the app, like com.example.myapp.'} error={problems.appId}>
                {(id) => <TextInput id={id} value={config.appId ?? ''} placeholder="com.example.app" invalid={Boolean(problems.appId)} onChange={(appId) => (appId ? patch({ appId }) : set(withoutSetting(config, 'appId')))} />}
              </Field>
            </li>
          ) : null}
          <Action label="Open a link" description="Open a web page or an app deep link on the device." on={Boolean(config.openUrl)} onToggle={(on) => (on ? patch({ openUrl: { url: '' } }) : set(withoutSetting(config, 'openUrl')))}>
            {config.openUrl ? (
              <Field label="Link" error={problems.url}>
                {(id) => <TextInput id={id} value={config.openUrl?.url ?? ''} placeholder="https://example.com or myapp://home" invalid={Boolean(problems.url)} onChange={(url) => patch({ openUrl: { url } })} />}
              </Field>
            ) : null}
          </Action>
          {offerTests ? (
          <Action label="Run UI tests" description={config.platform === 'ios' ? 'Runs xcodebuild test on this simulator.' : 'Runs your Gradle connected tests on this emulator.'} on={Boolean(tests)} onToggle={(on) => set(on ? withTests(config) : withoutTests(config))}>
              {android && config.test?.android ? (
                <div className="pair">
                  <Field label="Gradle module" error={problems.module}>{(id) => <TextInput id={id} value={config.test?.android?.module ?? ''} placeholder="app" invalid={Boolean(problems.module)} onChange={(module) => setAndroidTest({ module })} />}</Field>
                  <Field label="Gradle task" error={problems.task}>{(id) => <TextInput id={id} value={config.test?.android?.task ?? ''} placeholder="connectedDebugAndroidTest" invalid={Boolean(problems.task)} onChange={(task) => setAndroidTest({ task })} />}</Field>
                </div>
              ) : null}
              {!android && config.test?.ios ? (
                <>
                  <Field label="Xcode workspace or project (inside the project)" error={problems.container}>{(id) => <TextInput id={id} value={config.test?.ios?.container ?? ''} placeholder="MyApp.xcworkspace" invalid={Boolean(problems.container)} onChange={(container) => setIosTest({ container })} />}</Field>
                  <div className="pair">
                    <Field label="Scheme" error={problems.scheme}>{(id) => <TextInput id={id} value={config.test?.ios?.scheme ?? ''} placeholder="MyApp" invalid={Boolean(problems.scheme)} onChange={(scheme) => setIosTest({ scheme })} />}</Field>
                    <Field label="Test plan (optional)" error={problems.testPlan}>
                      {(id) => (
                        <TextInput
                          id={id}
                          value={config.test?.ios?.testPlan ?? ''}
                          invalid={Boolean(problems.testPlan)}
                          onChange={(testPlan) => {
                            const { testPlan: _old, ...rest } = config.test?.ios as IosTest
                            patch({ test: { ...config.test, ios: testPlan ? { ...rest, testPlan } : rest } })
                          }}
                        />
                      )}
                    </Field>
                  </div>
                </>
              ) : null}
            </Action>
          ) : null}
          <Action
            label="Take a screenshot"
            description="Saved with the run, also when something failed, so you can see the screen."
            on={config.screenshot}
            // A launched app usually shows a splash screen first, so a new screenshot waits a little; set 0 to take it at once.
            onToggle={(screenshot) => (screenshot ? patch({ screenshot, screenshotDelaySec: config.screenshotDelaySec ?? DEFAULT_SCREENSHOT_DELAY_SEC }) : set({ ...withoutSetting(config, 'screenshotDelaySec'), screenshot }))}
          >
            {config.screenshot ? (
              <Field label="Wait before the screenshot (seconds)" hint="Gives the app time to get past its splash screen. 0 takes it right away.">
                {(id) => <NumberField id={id} min={0} max={120} value={config.screenshotDelaySec ?? 0} onCommit={(delay) => (delay === 0 ? set(withoutSetting(config, 'screenshotDelaySec')) : patch({ screenshotDelaySec: delay }))} />}
              </Field>
            ) : null}
          </Action>
        </ul>
      </section>

      <SettingsGroup>
        <SettingRow icon="sliders" label="Device options" value={target ? deviceOptionsSummary(target) : 'Choose a device first'}>
          {target ? (
            <>
              {target.kind === 'android' ? <Check label="Show the emulator window" description="Off by default: it runs in the background and still takes screenshots." checked={!target.headless} onChange={(show) => patch({ target: { ...target, headless: !show } })} /> : null}
              <Check label="Keep it for the rest of the run" description="Later steps and loops reuse it instead of starting it again. It is stopped when the run ends." checked={target.keep === 'run'} onChange={(keepRunning) => patch({ target: { ...target, keep: keepRunning ? 'run' : 'step' } })} />
              <Field label="Start-up time limit (seconds)" hint="How long to wait for the device to finish starting.">
                {(id) => <NumberField id={id} min={10} max={900} value={target.bootTimeoutSec} onCommit={(bootTimeoutSec) => patch({ target: { ...target, bootTimeoutSec } })} />}
              </Field>
              {target.kind === 'android' ? <Check label="Cold boot" description="Ignore the saved snapshot and start fresh. Slower, but clean." checked={target.coldBoot} onChange={(coldBoot) => patch({ target: { ...target, coldBoot } })} /> : null}
            </>
          ) : (
            <p className="field__hint">Pick an emulator or simulator above to set its window, lifetime and start-up options.</p>
          )}
        </SettingRow>
      </SettingsGroup>
    </>
  )
}

function deviceOptionsSummary(target: NonNullable<DeviceStepConfig['target']>): string {
  const parts = [target.kind === 'android' ? (target.headless ? 'Hidden window' : 'Visible window') : 'Simulator', target.keep === 'run' ? 'kept for the run' : 'stopped after this step']
  return parts.join(' · ')
}

function Action({ label, description, on, onToggle, children }: { label: string; description: string; on: boolean; onToggle(on: boolean): void; children?: ReactNode }) {
  return (
    <li className={`action${on ? ' action--on' : ''}`}>
      <Check label={label} description={description} checked={on} onChange={onToggle} />
      {on && children ? <div className="action__body">{children}</div> : null}
    </li>
  )
}

function TextInput({ id, value, placeholder, invalid, onChange }: { id: string; value: string; placeholder?: string; invalid?: boolean; onChange(value: string): void }) {
  return <input id={id} className="input input--mono" type="text" spellCheck={false} autoComplete="off" value={value} placeholder={placeholder} aria-invalid={invalid ? true : undefined} onChange={(e) => onChange(e.target.value)} />
}
