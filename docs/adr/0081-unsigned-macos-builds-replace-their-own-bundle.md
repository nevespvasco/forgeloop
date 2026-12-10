# ADR-0081: An unsigned macOS build replaces its own bundle to update

* Status: Accepted
* Date: 2026-12-10

## Context

[ADR-0038](0038-the-app-updates-itself-from-github-releases.md) installs macOS updates through Squirrel, Electron's native
updater. Squirrel installs only into an app signed with a Developer ID and refuses any other, and the macOS builds are
not signed yet (there is no Apple Developer account behind the project). The fallback ADR-0038 chose was the release
page: the app downloaded the update, then sent the user to download it again by hand. Every Mac update was manual.

## Decision

A macOS copy that is not signed with a Developer ID installs the update itself, without Squirrel
(`main/mac-self-install.ts`). A signed copy keeps using Squirrel.

* **Which path.** On the first check `codesign --display` reads the running bundle. Only an `Authority=Developer ID
  Application:` line means Squirrel; anything else (ad-hoc, no signature, codesign failing) means self-install.
* **What is installed.** The zip electron-updater downloaded from the release and checked against the sha512 in
  `latest-mac.yml`, as for the AppImage. It is never handed to Squirrel (`autoInstallOnAppQuit` is off on this path).
* **How.** Only when the user presses *Restart to update* (and, as always, never mid-run):
  1. Refuse a copy run from the disk image (`/Volumes/…`) or from App Translocation: replacing it would not update the
     installed app.
  2. Create a `0700` staging folder (`.forgeloop-update-*`) next to the bundle, so the final move is a rename on one volume.
     A folder the user cannot write ends the attempt.
  3. Extract with `/usr/bin/ditto -x -k -- <zip> <folder>`: fixed program, argument vector, no shell, minimal `PATH`.
  4. Accept only exactly one `.app` folder (not a link) whose `Info.plist` has the running app's `CFBundleIdentifier` and the
     `CFBundleShortVersionString` the feed announced.
  5. Move the running bundle into the staging folder, move the new one into its place, and move the old one back if that
     fails. Then remove the staging folder, relaunch and quit.
* **Never a password, never a workaround.** No `sudo`, no admin prompt, no change to quarantine attributes or Gatekeeper
  settings. When the folder is not writable or macOS refuses the change, `HostUpdater.install` throws
  `InPlaceInstallUnavailable` and core switches the state to `manual`, which links to the release page.
* **Never lose the app.** If putting the old bundle back fails, the staging folder is kept, the error names where the old
  app is, and the clean-up of leftover staging folders skips any that still hold `previous.app`.

## Consequences

* Unsigned Mac copies update with one press, like the AppImage. A copy that cannot write its folder (a standard account
  with the app in `/Applications`) still goes to the release page.
* Integrity on this path rests on HTTPS to GitHub plus the sha512 in the feed, which come from the same release. That is
  the same trust as the AppImage, and weaker than Squirrel's signature check: whoever can publish a release can ship an
  update. Signing the builds moves a copy back to Squirrel with no code change.
* The bundle id and version checks catch a wrong or mislabelled package, not a malicious release.
* Tested in `tests/mac-self-install.test.ts` (swap, refusals, rollback leaves the old bundle, unwritable folder, disk
  image and translocation, leftovers, the codesign rule) and `tests/updates.test.ts` (`InPlaceInstallUnavailable` →
  `manual`). The real `ditto`, `codesign` and relaunch run only on a Mac.

## Alternatives considered

* **Keep the release page for unsigned builds.** Safe and simple, but every Mac update stays manual.
* **Sign the builds.** The right end state (it brings back Squirrel's signature check), but it needs a paid Apple Developer
  account. This decision does not block it.
* **Swap the bundle from a helper script after quitting.** Avoids replacing a running app, but adds a second program that
  outlives the app and a shell script to keep safe. macOS lets a running app's bundle be renamed (open files stay valid),
  and the app quits straight after the swap.
* **Strip quarantine or ad-hoc sign the new bundle.** Not needed: a file the app downloads itself carries no quarantine
  attribute, and the release bundle is already what the user runs.
