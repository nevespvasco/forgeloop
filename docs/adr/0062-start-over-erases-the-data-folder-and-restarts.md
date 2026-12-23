# ADR-0062: Start over erases the data folder and restarts the app

* Status: Accepted
* Date: 2026-12-08

## Context

Everything Forgeloop stores lives in one folder (`<userData>/data`): factories, templates, projects, runs, memory, providers,
the encrypted secrets file, settings, imported skills and their trust. Users had no way back to a first launch short of finding
that folder by hand. Stores keep parts of that state in memory, and the scheduler, the pull request watcher and the ACP
endpoint write into the folder, so emptying it under a running app would leave a half-erased, half-cached state.

## Decision

`app.resetAll()` (Settings → General → Start over) erases the contents of the data folder and restarts the app on the empty folder.

* It is refused while any run is active, so no run loses its history and no command keeps going.
* Before deleting, core stops the scheduler, the pull request watcher, the update check, the ACP endpoint and any device it booted,
  so nothing writes into the folder while it is emptied.
* `resetDataDir` deletes the entries inside the folder and keeps the folder. It does not follow links out of it and refuses `/`,
  a relative path and the home folder.
* The restart is the host's job (`Host.restart`), run after the reply has been sent. It clears every in-memory cache at once instead
  of teaching each store to forget.
* The UI asks first, in a dialog that says what goes (including saved keys) and that project folders are untouched.
* Only the data folder is erased. Project folders, run workspaces under `workspace.worktreeRoot`, the window position and the
  OS keychain entry that protects the secrets file are not ours to delete here.

## Consequences

* A first-launch state is one click away, which also helps reproducing problems.
* Credentials go with the rest: users must enter provider keys and integration tokens again. The dialog says so.
* Covered by `tests/reset-all.test.ts` (folder emptied, links not followed, unsafe paths refused, refusal during a run, project
  folder untouched).

## Alternatives considered

* Erase in place without a restart: every store and cache would need a "forget" path, and a missed one shows stale data.
* Offer partial resets (keep providers and keys): useful, but a separate decision; the first version erases everything, as asked.
* Delete the data folder itself: the host expects it to exist at startup and the restart would race its recreation.
