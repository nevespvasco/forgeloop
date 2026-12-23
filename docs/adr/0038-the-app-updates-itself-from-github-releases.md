# ADR-0038: The app updates itself from its GitHub releases, on by default, and installs only when the user can afford it

* Status: Accepted
* Date: 2026-12-04

## Context

New versions are published as GitHub releases (AppImage, .deb, macOS dmg and zip), and nothing told an installed copy
that one existed: users stayed on whatever version they first downloaded. Forgeloop is local-first and, until now, made
no network call the user had not configured (model endpoints, GitHub, Notion, a git remote on a button press). Updating
needs one: asking the project's release feed whether there is something newer, then downloading it.

## Decision

* **electron-updater** checks the project's GitHub releases (`publish` in `electron-builder.yml`, baked into the package
  as `app-update.yml`). The release workflow attaches the `latest-linux.yml` / `latest-mac.yml` files electron-builder
  writes, which list each package with its sha512, plus the macOS blockmaps. A download is only staged if its sha512 matches.
  The feed's owner and repository are fixed at build time; nothing in settings, a file or a model can change where the app
  looks.
* **Core owns the policy** (`core/updates.ts`): when to look, what the UI is told, and when installing is allowed. The
  host (`main/updater.ts`) owns the mechanism behind a small `HostUpdater` interface, so the policy is tested without
  Electron. The version the feed reports is untrusted: anything that is not plain semver, or not newer than the
  running app, is treated as "up to date". Downgrades and pre-releases are off.
* **On by default, one switch to turn off.** `settings.checkForUpdates` (default `true`) checks 15 s after launch and every
  24 h while the app is open. This is the second background network call in the app, next to following pull requests
  (ADR-0022), and the only one that is on by default. It sends nothing but the request itself. "Check now" in
  Settings → General works whatever the switch says.
* **Install in place where the package allows it.** A new version downloads in the background. When it is staged, the UI
  offers "Restart to update" (Settings → General, the sidebar, a toast). An AppImage or macOS update is also applied when
  the app next quits. A .deb update is installed with `pkexec`/`sudo dpkg -i`, so the system asks for the password, and
  only when the user presses the button (asking for a password while the app closes would be a surprise).
* **Never mid-run.** Installing restarts the app, so `updates.install()` is refused while any run is in progress.
* **Falling back to the download page.** Squirrel refuses to update an unsigned macOS app. When the staged download cannot
  be installed in place, the state becomes `manual` and the UI links to that version's release page.
  On macOS an update counts as downloaded only once Squirrel has checked and staged it (electron-updater reports the zip
  earlier), so an unsigned app goes to `manual` instead of offering a Restart that cannot install. An unsigned build now
  installs the update itself instead ([ADR-0081](0081-unsigned-macos-builds-replace-their-own-bundle.md)); `manual` remains
  for a copy that cannot replace its own bundle. A development build,
  an unpacked folder (no `APPIMAGE`) or Windows reports `unsupported` and never checks.
* **Tests never reach the feed.** `FORGELOOP_DISABLE_UPDATES=1` (set by the e2e and benchmark scripts) makes a packaged
  build report `unsupported`.

## Consequences

* Users get new versions without visiting the releases page, starting with the first version that ships this code.
  Older installs have to be updated by hand once.
* A release must carry its `latest-*.yml` files, or installed copies report "Could not check for updates". The release
  workflow uploads them; a hand-made release must too.
* Package integrity rests on HTTPS to GitHub plus the sha512 in the feed, which come from the same release: whoever can
  publish a release can ship an update. On macOS a signed build adds Squirrel's code-signature check.
* Tested in `tests/updates.test.ts` (version rules, states, single flight, install guard, timing, the setting's default)
  and in `e2e/smoke.mjs` (the bridge reports a disabled updater and does not check).

## Alternatives considered

* **Only tell the user a new version exists** and link to the download. No new dependency and no package handling, but
  every user would still have to download and install by hand, which is what this change is meant to remove.
* **Off until switched on.** Stricter local-first, but most users never visit the setting and would stay on old versions,
  including ones with security fixes.
* **Our own feed or checksum file on a separate host.** A second host to run and trust, for no gain over GitHub releases,
  which already hold the packages.
