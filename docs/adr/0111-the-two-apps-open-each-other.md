# ADR-0111: The two apps open each other

* Status: Accepted
* Date: 2026-12-12

## Context

Forgeloop and Forgeloop Autopilot are two apps from one repository (ADR-0093). They share no data and run side by side, but
someone who uses both has to go through the dock or the launcher to move from one to the other. They are also **separate
installs**: tags `v*` build Forgeloop, tags `autopilot-v*` build Autopilot, and installing one does not install the other. So the
other app being absent is the normal case, not an error.

## Decision

* Each window has a **switch to the other app**, always at the top of the sidebar next to the app's name: a round button with
  the other app's mark, its name as the title (Autopilot's sidebar has room for the name and always shows it). A press lights the mark from
  behind in the other app's colour; when that app is there, the mark leaves upwards and settles back. There is no spinner, tick or changing
  text: the other window coming up is the answer (changed 2026-12-23). A screen reader still hears both states. Ctrl/⌘+Shift+O does the same, and the assisted app's command palette lists it.
  When the window is narrow or the sidebar is a rail, Autopilot moves it to the top bar beside its pause switch; the assisted
  app keeps it in the collapsed rail.
* When the other app is **not installed** the button stays, quieter and with a dashed outline. Pressing it explains that it is a
  separate download and offers the download page. It asks again whenever the window gets focus, so installing the other app
  lights it up without a restart.
* The window sends **nothing**. `app.sibling()`, `app.openSibling()` and `app.openSiblingDownload()` take no argument; which app,
  where it is looked for, how it starts and which page offers it are fixed by each entry point (`SiblingDescriptor` in
  `core/sibling-launcher.ts`, passed to `createShell({ sibling })`). `src/main/shell.ts` names neither app.
* The other app is found and started **without a shell and without a URL scheme**:
  * macOS: `/Applications/<name>.app`, `~/Applications/<name>.app`, then `mdfind` with a fixed bundle-id query; started with
    `open -b <bundle id>`, which also brings a running copy to the front.
  * Linux: the executable in `/usr/bin`, `/opt/<name>/`, on the `PATH` or in `~/.local/bin`, then the newest runnable AppImage
    named like our `artifactName` in the running AppImage's folder, `~/Applications`, `~/Downloads` and `~/.local/bin`; started
    with `spawn(file, [])`, detached. A `.desktop` file's `Exec=` line is never read (it is shell text). A copy that already
    runs answers through its own single-instance lock by focusing its window.
  * The child gets an allow-listed environment (display and session variables, `HOME`, `PATH`, locale): no `ELECTRON_*`, so a
    development build never makes the other app load its pages, and no token or key.
* The download page is `https` only (checked when the launcher is built) and is opened through the shell's `openExternal`. The
  loopback-only `Host.openExternal` of ADR-0065 is not widened.

## Consequences

* The two apps know each other's name, bundle id and executable name, and the repository's release URL. A rename in
  `electron-builder*.yml` has to be followed in the two entry points (`src/main/index.ts`, `src/editions/autopilot/main/index.ts`).
* A custom `forgeloop://` scheme would have shown "installed" for free, but it would let any web page launch the app and needs
  `open-url` on macOS and a registered `.desktop` on Linux; if one is added later its handler must ignore its payload.
* Windows has no release, so the other app is reported as not installed there.
* The mocks (`npm run dev:ui`, `dev:ui:autopilot`) show both states: `?sibling=missing` and `?sibling=fails`.
* Tested in `tests/sibling-launcher.test.ts` (argument vectors, version choice, environment, descriptor checks),
  `tests/sibling-helpers.test.ts` (what a press does) and the contract tests of both apps; the e2e run checks the button is on
  the page and, with nothing else installed, in its "not installed" state.

## Alternatives considered

* **One installer with both apps:** would reverse ADR-0093's separate releases, data folders and update feeds.
* **A custom URL scheme:** see Consequences; detection is nicer, the attack surface is not worth it.
* **A menu on the app name (workspace switcher):** hides the other app behind a click; a button that is always visible says the
  other app exists without being asked.
