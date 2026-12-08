# ADR-0036: Device steps for emulators and simulators: a step with optional actions, no shell

> Amended by [ADR-0065](0065-running-the-app-web-several-platforms-on-demand.md): the step is now "Run the app", with a web platform and several platforms per step.

* Status: Accepted
* Date: 2026-12-04

## Context

[ADR-0035](0035-device-targets-for-command-steps.md) lets a command step run against a browser, an Android emulator or an
iOS simulator. That solved booting, waiting, sharing and cleaning up, but not the work a mobile test run needs on the
device: someone still writes `adb -s $ANDROID_SERIAL install …`, `am start …`, `xcrun simctl launch …` and the Gradle or
`xcodebuild` line by hand, there is no screen to pick a device (it was a hand-edited flow file), and every command is shell
text the user has to read before approving. Mobile is where "almost plug and play" matters most: the steps are always the
same few, the tools have many flags, and a typo is slow to find (an emulator boot is minutes).

ADR-0035 turned down "a separate device step that boots, followed by command steps that use it", for two reasons: it splits
one test across steps that only work together, and a failure between them leaves the device to the user to clean up.

## Decision

* **A `device` step kind** for Android emulators and iOS simulators. Its settings (`Step.device`, `DeviceStepConfigSchema`)
  are the platform, the device and a set of **optional actions**; an action is on when its setting is present, and a new step
  has none on. Nothing is mandatory: a step with no action just gets the device ready, and later steps (command or device)
  that name the same emulator or simulator reuse it, because the lease is the same one ADR-0035 already keeps per run.
* **The actions**, always in this order: uninstall, install an `.apk` / `.app` from the project, clear the app's data
  (Android `pm clear` after the install; on iOS "no saved data" is an uninstall before the install), launch the app, open a
  link (web page or deep link), run the project's UI tests (Android: `./gradlew :<module>:<task>`; iOS: `xcodebuild test`
  with `-destination id=<udid>`), take a screenshot (after an optional wait, `screenshotDelaySec` 0–120, 3 by default when
  switched on in the editor, so a just-launched app is past its splash screen; a cancel ends the wait at once). Defaults are the usual ones (`app`, `connectedDebugAndroidTest`) and
  every one can be changed.
* **No shell on this machine.** Each action is a fixed program with the values as separate arguments (`execFile`), through the
  driver bound to the leased device (`DeviceActions`: `adb -s <serial> …`, `xcrun simctl <verb> <udid> …`), so no other
  emulator or simulator is touched. The UI tests run through `runCommand` with a new `argv` form (no `sh -c`); the text the
  user approves is built from the same settings. The one place text reaches a shell is `adb shell …` on the *device*; every
  value there is validated and wrapped by `quoteForDeviceShell` (single quotes, tested against a real `sh`).
* **Strict where it counts, lenient where people type.** The device is picked from `devices.list()` and its names stay
  strict in the schema (ADR-0035). The free-text fields (app id, paths, link, module, scheme) only have length caps in the
  schema, so a half-typed draft saves like an empty command does; `deviceConfigIssues` applies the strict patterns
  (nothing can start with `-`, the link has no whitespace or quote, paths stay inside the project and end in `.apk`, `.app`,
  `.xcworkspace` or `.xcodeproj`) when the step runs, **before the approval gate**, and the drivers check them again before a
  tool sees them. The editor shows the same messages next to each field.
* **Asks first, boots second.** A device step installs and runs the project's own code, so it always waits for approval
  unless the factory trusts commands ([ADR-0010](0010-command-steps-approval-and-trust.md)); imports reset that trust, so an
  imported device step always asks. The approval shows each thing the step will do in plain words. The device is prepared
  after the yes, and the project files (app, Gradle wrapper, Xcode project) are found *before* it boots, confined to the
  project (`resolveProjectPath`: realpath inside the root, no symbolic links), so a missing build never costs a boot.
* **One step, one cleanup.** The step acquires the device, runs the actions and releases it (`keep: 'step'`) or leaves it to
  the run (`keep: 'run'`, the default) exactly as a command step does, so the objection in ADR-0035 does not apply: nothing
  is split across steps, and a failure between actions cannot strand a device.
* **Failures.** The first action that fails stops the rest, except the screenshot, which is still taken. A test run that
  exits non-zero fails the step unless *allow non-zero exit* is on (for a test → fix loop), which covers only the tests: a
  setup failure always fails the step. Uninstalling an app that is not there is not a failure.
* **Screenshots stay with the run.** A PNG (signature checked, 20 MB cap) is written to `runs/<id>/screenshots/` with the
  atomic writer, so deleting or pruning the run removes it. The bridge returns it as a `data:` URL by name (`runs.screenshot`,
  names matched against `^\w[\w.-]*\.png$`); the CSP already allows `data:` images.
* **Audit trail.** Besides `device.ready` and `device.released`, each action is a `device.action` event (action, ok, time,
  a short note); the step keeps `deviceActions` and `screenshots`, and its output has one line per action followed by the
  tests' own output and `exit code: N`.
* **An editor.** Add step → Device: platform, a picker over the emulators and simulators this computer has (with their
  state and, when there are none, why and how to create one), the actions as switches that open their own fields, and a
  plain-language summary of what will happen. The step stores a device *name* (an AVD name; an iOS simulator name and
  runtime), so a flow file works on a teammate's computer. The same picker closes the gap ADR-0035 left for command-step
  targets. **Forgeloop does not create emulators or simulators**; it lists the ones Android Studio and Xcode made.

## Consequences

* A mobile run is a few switches instead of a handful of commands, and what will run is readable at the approval.
* Command steps with a target stay (browsers, custom tooling, anything the actions do not cover); ADR-0035 is still the
  rule for them.
* More surface that touches the user's tools: the action methods in `android.ts` and `ios.ts`, `quoteForDeviceShell`,
  `resolveProjectPath`, and the `argv` form of `runCommand` are the places to keep strict. They are tested with fake `adb`,
  `emulator` and `xcrun` programs that record their arguments (`tests/device-step.test.ts`), including that no value is
  split or expanded.
* The Gradle wrapper must be in the project root and iOS tests need the app built under the project folder; the editor and
  the errors say so. Real emulators and simulators are still not part of the automated tests (as in ADR-0035); the e2e
  covers the bridge, the clear failures and the screenshot name check.
* A device step in a parallel group is allowed: two steps that want the same emulator wait for each other, as in ADR-0035.

## Alternatives considered

* **Only an editor for the command step's target, with buttons that write the commands.** Less code, but the user still ends
  up with shell text to read and maintain, which is what this was meant to remove.
* **Device actions as separate step kinds** (install, launch, test, screenshot): more steps to add and order for one
  task, and each would need the device.
* **Templating `{{device.serial}}` into commands**: rejected again, as in ADR-0035; model output must never reach a command.
* **Creating emulators and simulators from the step** (`avdmanager`, `simctl create`, system image downloads): large downloads
  and many options; left for later. The step lists the ones that exist and says how to create one.
* **Free-text fields strict in the schema**: a draft being typed could not be saved. The strict check runs where the value
  is first used (before the approval), and again in the driver.
