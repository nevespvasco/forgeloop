# ADR-0026: Renaming the app to Forgeloop without breaking existing installs or files

* Status: Superseded by ADR-0048 (the rename stands; data written under the old name is no longer read)
* Date: 2026-12-03

## Context

Up to 0.3.x the app was called AI Factory. The name appears in more than titles. Some places hold the user's data or
are read back later, so renaming them carelessly loses data or breaks files people already have:

* **The user data folder.** Electron names it after the app (`~/.config/AI Factory`,
  `~/Library/Application Support/AI Factory`). It holds `data/` (factories, runs, settings, encrypted secrets),
  `window-state.json`, the renderer's localStorage and Chromium's encryption state.
* **The keychain entry for saved secrets.** Electron 45 names the OS keychain item (macOS) or Secret Service / KWallet
  entry (Linux) after `app.name` at startup: `"<name> Safe Storage"`. This is in Electron's
  `ElectronBrowserMainParts::PostCreateMainMessageLoop` and `BrowserProcessImpl::CreateOSCryptAsync`, both before
  `ready`. A new name means a new, empty entry, so every saved API key and integration token would stop decrypting.
  The Linux fallback without a keyring uses a fixed key and is not affected.
* **Workflow exports and project flow files**, tagged `"format": "ai-factory.workflow"`, live in people's downloads
  and are committed to repositories (`.factory/flows/*.flow.json`).
* **Pull request descriptions on GitHub**, whose generated part sits between `<!-- ai-factory:begin/end -->` markers
  (ADR-0023).
* **Renderer preferences** in localStorage under `ai-factory.theme` and `ai-factory.sidebar*`.

Other identifiers are not about the product name and stay: the `factory` domain concept, `.factory/` folders,
`window.factory`, and the SonarCloud project key (`nevespvasco_ai-factory`, which must match the SonarCloud dashboard).

The GitHub repository was first kept as `ai-factory`, then renamed to `nevespvasco/forgeloop` the same day. GitHub
redirects the old web and git URLs, so existing clones, issue links and links in old PR descriptions keep working.

## Decision

Everything new is written with the new name. Everything written under the old name is still read. Nothing is
deleted.

* **User data folder:** on startup, before Electron reads the folder, `migrateUserData` (`core/store/user-data-migration.ts`)
  checks for the new folder. If only `<appData>/AI Factory` exists, it **copies** it into a staging folder and renames
  that into `<appData>/Forgeloop`, so the new folder is either complete or absent. Chromium caches and the
  single-instance lock files are not copied. The old folder is left untouched, so an interrupted copy or a reinstalled
  0.3.x loses nothing. If the copy fails, the app runs on the old folder for that start and tries again next time.
  An explicit `--user-data-dir` is used as given and never migrated.
* **Keychain entry:** the migration writes `migrated-from.json` into the new folder. While that marker names
  `AI Factory`, the main process sets `app.name` to `AI Factory` until `ready`, so Electron keeps using the existing
  keychain entry. On `ready` it sets the visible name back to `Forgeloop` before any window or menu exists. Fresh
  installs use `Forgeloop Safe Storage`. The marker is read against a fixed allow-list, because it sits in a
  user-writable folder.
* **Workflow format:** exports and project flow files are written as `forgeloop.workflow`. Import accepts both
  `forgeloop.workflow` and `ai-factory.workflow` (`WORKFLOW_FORMAT`, `LEGACY_WORKFLOW_FORMAT` in `shared/domain.ts`).
  An old-format import gets no special treatment: `trustCommands` and `schedule.enabled` are reset as for any import.
* **PR description markers:** new sections use `<!-- forgeloop:begin sha=… -->` / `<!-- forgeloop:end -->`.
  `parseAiSection` recognises both names. A start and end with different names is treated as damaged (the update
  refuses, as for any damaged markers), and an old section next to a new one counts as two sections. Rewriting an old
  section replaces it, markers included, with the current ones. Generated text cannot forge a marker of either name.
* **localStorage:** keys are `forgeloop.*`. Reads fall back to `ai-factory.*` (`lib/storageKeys.ts`). The old keys are
  left in place.
* **Packaging:** `appId: dev.forgeloop.app`, `productName: Forgeloop`, `executableName`, `desktopName` and
  `StartupWMClass` all `forgeloop` and matching. The npm package name is `forgeloop`.

## Consequences

* Upgrading keeps factories, run history, settings, window position, theme and saved secrets. The old folder takes disk
  space until the user deletes it. We never delete it for them.
* A migrated install keeps a keychain entry named `AI Factory Safe Storage`. This is visible in Keychain Access or
  Seahorse, and harmless. On macOS the new bundle id may make the system ask once whether Forgeloop may use that entry.
  The user should choose *Always Allow*. Unsigned builds may ask again on every update, as before.
* `app.name` is briefly the old name during startup. Nothing user-visible exists before `ready`, and the menu and window
  are built after the name is set back. If a future Electron reads `app.name` for the keychain lazily (after `ready`),
  migrated secrets stop decrypting. The store treats that as "no key saved" and the user re-enters it. Re-check this
  when upgrading Electron.
* A project flow file saved again by Forgeloop changes one line (`format`) in the repository. A teammate still on 0.3.x
  cannot import files written by Forgeloop. They need to upgrade.
* A single in-flight PR description keeps working across the upgrade. The next update rewrites its markers.
* Tests: `tests/user-data-migration.test.ts` (fresh, migrated, existing, symlinks, failure fallback, keychain name),
  `tests/services.test.ts` and `tests/integrations-services.test.ts` (old-format import and project flows),
  `tests/pr-description.test.ts` and `tests/ci-integration.test.ts` (old markers), `tests/renderer-lib.test.ts`
  (preference fallback).
* Removing any of the compatibility paths is a breaking change and needs its own decision. The earliest point would be
  a major version, with a release note.

## Alternatives considered

* **Keep the internal identifiers (`AI Factory` folder, `ai-factory` tags and markers) forever.** No migration risk,
  but the old name stays in every file people share and every PR description, and in the data folder they back up.
* **Move the user data folder instead of copying it.** Faster and no duplicate data, but a crash mid-move or an old
  version still running could leave the data split or in use. Copy-then-rename is atomic from the app's point of view.
* **Re-encrypt secrets under a new keychain entry.** That means decrypting with the old entry, which needs a process
  running under the old name, or reimplementing Chromium's key derivation per platform. Both are fragile in
  security-sensitive code, and keeping the old entry name is simpler.
* **Ask the user to re-enter keys after the upgrade.** Simple, but it is data loss from the user's point of view.
* **Keep writing `ai-factory` markers in PR descriptions.** Markers are invisible when rendered, so this was viable. We
  chose consistency because reading both names costs one regex alternative and is tested.
