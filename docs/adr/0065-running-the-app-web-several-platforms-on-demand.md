# ADR-0065: Running the app: a web platform, several platforms per step, and a Run app button

* Status: Accepted
* Date: 2026-12-08
* Amends: [ADR-0036](0036-device-steps-for-emulators-and-simulators.md)

## Context

The Device step (ADR-0036) can start an Android emulator or an iOS simulator and run the project's app on it, but a web
project had nothing equivalent: no way to end a factory by starting the dev server, waiting until it answers and opening
it. A step also had exactly one platform, and the app could only be run from inside a run, never on a whim.

## Decision

* **One step, now called "Run the app".** `Step.app` (`AppRunConfig`: `web?`, `android?`, `ios?`) lists the platforms to run;
  a platform is on when its key is present. It is additive: `appRunOf(step)` reads `step.app`, or the older `step.device` as a
  single platform, and the editor writes `app` and drops `device` on the first edit. Platforms run in the order web, Android,
  iOS; one failing does not skip the others, and the step fails at the end with every reason. The audit trail tags actions and
  devices with their `platform` only when several are on, so a one-platform step reads exactly as before.
* **Web = the project's own dev server.** `WebRunConfig` holds a literal command, a URL, a wait, what to keep (`step`, `run`,
  `until-stopped`), whether to open it and an optional screenshot (off by default, attachable to agents like device
  screenshots). The command is never a template and never a shell: `splitCommandLine` makes an argument vector and
  `startProcess` (`core/exec.ts`) spawns it detached in its own process group with the allow-listed environment, `CI` removed
  and `BROWSER=none`. A step asks like a command unless `trustCommands`.
* **Loopback only.** The URL must be `http(s)` on `localhost`, `127.0.0.1` or `[::1]` (`isLoopbackHttpUrl`), checked by
  `webConfigIssues` before the approval, by the probe, and again in `main` before `shell.openExternal` or the capture window.
  The readiness probe is a plain GET to that address; any HTTP answer counts, and a process that exits first fails the step.
* **`AppRunManager`** (`core/app-run/manager.ts`) owns the servers: one per project, reused when the same command and URL
  already answer, owner `run` or `user`, released with the run when `keep` says so. An address that already answers when we
  start is treated as the user's own server and is never stopped by us. An unattended run (`schedule`, `ci`) downgrades
  `until-stopped` to `run`. Everything stops when the app quits.
* **Screenshots of a page** come from `capturePage` in `main/capture-page.ts`: a hidden, sandboxed window with a throwaway
  session, no preload, permissions denied, popups blocked, and only loopback, `data:` and `blob:` requests allowed.
* **Run app on demand.** `Project.runApp` (an `AppRunConfig`, machine-local, never exported) is what the *Run app* button in
  the project and factory headers starts, with Open, Stop and Logs while it runs; `appRun.suggest(projectId)` proposes a setup
  from `package.json` (script, package manager, default port), `gradlew` and an Xcode project, and only suggests. Mobile
  platforms use the same `DeviceProvider` with the run key `app:<projectId>:<platform>`, never tests or screenshots.
  Statuses are pushed over `factory:app-run`. Archiving a project stops its app; deleting forgets it.

## Consequences

* A web project can end a factory by running itself; every project can be run in two clicks. The renderer keeps working in
  `dev:ui` through `api/mockAppRun.ts`.
* Nothing the user or a model typed is shell text, and the only network traffic added is to the user's own loopback server.
* Tests: `tests/app-run.test.ts`, `tests/app-run-services.test.ts`, the renderer tests in `tests/renderer-device-step.test.ts`,
  and the web step in `e2e/smoke.mjs`.

## Alternatives considered

* **A separate web step.** Rejected: the user wants to pick one or more platforms in one place, and the approval, record and
  editor are the same.
* **Running the command through a shell.** Rejected for the same reason as ADR-0036: no typed value is shell text.
* **Stopping the server at the end of the run.** Rejected as the only option: looking at the result is the point. It stays
  available as `keep: 'run'` and is what an unattended run falls back to.
* **Polling the page for readiness through a browser.** A plain loopback GET is enough and needs no window.
