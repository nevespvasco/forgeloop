# ADR-0035: Device targets for command steps: structured, approved first, one holder per device

* Status: Proposed (a dedicated device step, with built-in actions, was added later in [ADR-0036](0036-device-steps-for-emulators-and-simulators.md); this ADR still governs command-step targets and the lease)
* Date: 2026-12-03

## Context

Command steps ([ADR-0010](0010-command-steps-approval-and-trust.md)) run tests in the project, so *generate → test → fix*
works for code that runs on this machine. Front-end and mobile projects test against something else: a browser (headless
in CI, headed when you want to watch), an Android emulator or an iOS simulator. Today a factory can only do that if the
command itself boots the device (`emulator -avd … & sleep 60 && npm test`). That has four problems:

* The command text grows device plumbing that is easy to get wrong and hard to read before approving it.
* Nothing waits for the device to be really ready, and nothing shuts it down, so a failed step leaves an emulator running.
* Two runs, or two parallel steps, that want the same emulator fight over it.
* A loop boots the device again on every iteration.

The command must stay what the user approved: literal text, never templated, run with an allow-listed environment.
Whatever prepares a device must not become a way around that.

## Decision

* **A `target` on command steps**, as structured data (`DeviceTargetSchema` in `shared/domain.ts`), never as text that
  is spliced into the command:
  * `browser`: `chromium`, `firefox` or `webkit`, headless (default) or headed;
  * `android`: an AVD name, headless (default), optional cold boot;
  * `ios`: a simulator name or UDID, optional runtime (macOS only).

  Every kind has `bootTimeoutSec` (10–900, default 240, separate from the command's own timeout) and `keep`. Names are
  validated with strict patterns (an AVD name cannot start with `-`), so a name can never be read as an option by the
  tools that receive it. Unset means "this machine", exactly as before. Only command steps may have a target: a model
  step with one fails the run with a clear message.
* **Prepared after the approval, never before.** The engine asks for the device only once the step's gate (or trust)
  has let the command through. A rejected step boots nothing. A device that does not start fails the step **even with
  `allowFailure`**: that flag is about the command's exit code, not about the setup it needs.
* **The target changes the environment, not the command.** A driver hands back a lease: extra environment, extra tool
  folders and an optional wrapper program. `runCommand` accepts only:
  * environment names from a fixed list (`DISPLAY`, `WAYLAND_DISPLAY`, `XAUTHORITY`, `PLAYWRIGHT_BROWSERS_PATH`,
    `ANDROID_HOME`, `ANDROID_SDK_ROOT`, `ANDROID_SERIAL`, `JAVA_HOME`, `DEVELOPER_DIR`, `SIMULATOR_UDID`) or Forgeloop's
    own `FORGELOOP_*` names, with capped values and no NUL;
  * absolute tool folders, put in front of `PATH`;
  * a wrapper that is an absolute program path (for example `xvfb-run -a`). The command stays a single argument of
    `/bin/sh -c` behind it.

  So a lease can never add a secret or a relative program to the child's environment. Drivers never see the command
  text. The command can read `FORGELOOP_BROWSER` and `FORGELOOP_HEADLESS` to know what it was asked for.
* **One holder per device** (`DeviceManager`, `KeyedMutex`). Devices that compete for one resource (an AVD, a simulator)
  are keyed; a second step or run waits its turn, in arrival order, and can be cancelled while it waits. Browsers are not
  exclusive and are never cached: the project's own test runner starts them.
* **Reuse within a run.** `keep: 'run'` (default) keeps a keyed device for the rest of the run, so a test → fix loop boots
  once; later steps get it with `reused: true`. `keep: 'step'` is released by the engine right after the step, even when
  the command fails.
* **Only what Forgeloop started is shut down.** A device that was already running is used as it is and left running.
  The run manager releases what a run kept **before** `run.finished`, on success, failure and cancel alike, and the app
  releases everything still held when it quits. A device that cannot be stopped does not fail the run.
* **Audit trail.** `device.ready` (which device, whether Forgeloop booted it, boot time, reused or not) and
  `device.released` (shut down or left running) are run events like any other; the step keeps `device`, and its output
  gets a `device: <label>` line above `exit code: N`.
* **Drivers per kind** behind one interface (`DeviceDriver`: `list` and `acquire`), registered in `createAppServices`.
  A kind with no driver fails with "not available in this build". Drivers that run tools use `execFile` (never a shell),
  with time limits, and honour the step's cancel signal.
* **Discovery and setup.** `devices.list()` over the bridge reports each device and, when it is unavailable, why, in
  words the user can act on. The setup checklist (doctor) gets a row per kind (browser and Android everywhere, iOS on macOS
  only); the Android and iOS rows are never a failure, since emulators and simulators are optional. The rows look at files
  and PATH only and never start a device tool: the first `simctl` call on a Mac starts the simulator service and can take
  many seconds, which the checklist (run on launch and from Settings) must not wait for.
* **Drivers for all three kinds.**
  * **Browser.** Headless needs nothing. Headed uses the user's screen on macOS or when `DISPLAY` / `WAYLAND_DISPLAY` is
    set, otherwise a virtual display through `xvfb-run`, and otherwise fails with what to install.
  * **Android.** The SDK is found through `ANDROID_HOME`, `ANDROID_SDK_ROOT`, Android Studio's default folder, then PATH;
    AVDs come from `emulator -list-avds`. An AVD adb already sees running is used as it is (`bootedByForgeloop: false`).
    Otherwise the emulator is started detached on the first free console port (`-no-window` when headless,
    `-no-snapshot-load` for a cold boot) and polled until `sys.boot_completed` is `1`, within `bootTimeoutSec`. A crash
    reports the emulator's last words; a timeout or a cancel shuts down what was started. The AVD name is checked again
    before any process sees it. The command gets `ANDROID_SERIAL` (plus the SDK folders and `JAVA_HOME`), and release
    stops only an emulator Forgeloop started (`adb emu kill`, then the process group).
  * **iOS** (macOS only). Simulators come from `xcrun simctl list devices --json`, read field by field (only iOS runtimes,
    only well-formed UDIDs). A target names a simulator by UDID or by name; a name under several runtimes gets the one
    already booted, else the newest runtime, unless `runtime` narrows it (`iOS-18-2`, `18.2` and `iOS 18.2` are the same).
    A simulator that is booted, or booting, is used as it is. Otherwise `simctl boot` starts it without opening the
    Simulator app and `simctl bootstatus` waits for it within `bootTimeoutSec`; a failure reports what simctl said, and a
    timeout or a cancel shuts down what was booted. One Xcode marks unavailable is refused with Xcode's reason. The command
    gets `SIMULATOR_UDID` (and `DEVELOPER_DIR` when set), and release shuts down only a simulator Forgeloop booted.

## Consequences

* **A target is not a sandbox.** The command still runs as the user, with everything [ADR-0010](0010-command-steps-approval-and-trust.md)
  says. The target only decides which device is ready and which few names are added to the environment.
* **Imports keep the target, and that is safe**: it is data, it can only name a device, and an imported factory's commands
  start untrusted anyway, so nothing boots before the user approves the command.
* A long-lived device per run means a run that waits at a gate can hold an emulator another run is waiting for. That is
  the price of booting once per loop; `keep: 'step'` is there for factories where it matters.
* A device left running by a crash (the app was killed before it could release) is found "already running" next time and
  is then used, not shut down. Users stop it themselves.
* Each driver must stop waiting for a device after `bootTimeoutSec`; the command's `timeoutSec` starts only once the
  device is ready.
* iOS simulators need macOS. `targetAvailableOn` exists so the step editor can say so before a run rather than halfway
  through it; no screen uses it yet.
* Tested in `tests/devices.test.ts` (schema, mutex, browser driver, manager, environment rules, command steps with a
  target, the run manager's release), in `tests/android-driver.test.ts` (against a fake SDK whose `emulator` and `adb`
  scripts share state: listing, booting on a free port, reuse, the window rules, unknown and unsafe names, a crash, the boot
  time limit, cancel), in `tests/ios-driver.test.ts` (against a fake `xcrun simctl`: reading its list, choosing by UDID,
  name and runtime, booting, reuse, unavailable and unsafe names, a boot failure, the time limit, cancel, the macOS-only
  setup row) and by the e2e smoke test ("command step ran on a browser target"). Not yet on macOS, and not yet against a
  real emulator or simulator.

## Alternatives considered

* **Let the command boot the device** (today's workaround): no new code, but every factory re-implements booting,
  readiness and cleanup in text the user has to read and approve, and nothing stops two runs sharing one emulator.
* **Template the device into the command** (`{{device.serial}}`): convenient, but it breaks the rule that a command is
  literal and never templated. Environment variables give the command the same information without changing its text.
* **Boot when the step starts, before the gate**: saves the boot time while the user reads, but a rejection would still
  have booted something, and an untrusted, unapproved step would have caused work on the machine.
* **Pass the lease's environment through unfiltered**: simpler for future drivers, but one bug in a driver could put a
  secret into a command's environment. A fixed list keeps [ADR-0010](0010-command-steps-approval-and-trust.md)'s promise.
* **A separate "device" step kind** that boots, followed by command steps that use it: more flexible, but it splits one
  test into steps that only work together, and a failure between them leaves the device to the user to clean up.
