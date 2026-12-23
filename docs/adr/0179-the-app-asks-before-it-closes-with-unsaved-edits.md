# ADR-0179: The app asks before it closes with unsaved edits

* Status: Accepted, completes [ADR-0177](0177-nothing-hidden-one-purpose-per-screen.md) ("unsaved text is never lost in silence")
* Date: 2026-12-23

## Context

A page that is saved with a button asks before it is left, but closing the window or quitting lost the edits of a project, a template, a
memory note or a provider without a word. The page cannot ask for itself: Electron runs `before-quit` first, where the services stop and every
run is cancelled, and only then `beforeunload`. A page that refused there kept a window open with nothing behind it.

## Decision

* The page tells the main process **what is unsaved**, one way, on `factory:unsaved` (`FactoryApi.setUnsaved`), whenever it changes. It sends
  only the fixed words of `shared/unsaved.ts`. The sender is checked and anything else counts as nothing.
* `main/leave-guard.ts` holds that and asks with a native dialog, *Discard changes* or *Cancel* (the default). It is asked **before** anything stops:
  * closing the window, and `before-quit` (Ctrl/Cmd+Q, the menu, `app.quit()`), which holds the quit back and starts it again on Discard;
  * *Restart to update*, before the install, because on Linux the package is replaced before the app quits. Runs are counted again after the answer.
    Cancel installs nothing and the update stays ready. An install that fails leaves the app guarded again.
* `app.resetAll` never asks: its restart releases the guard, because the data is already gone.
* Once the services stop, the guard is released, so nothing the page still says can keep the window.
* Two ways of leaving at once share one question. A page that crashed, was reloaded or was closed has nothing unsaved.

## Consequences

* Cancel leaves every run going (`e2e/smoke.mjs`; `tests/main-leave-guard.test.ts` and `tests/main-updater-install.test.ts` cover the restart paths).
* A new page with a Save button passes its kind to `useLeaveGuard`; a draft that outlives its page is added to `features/shell/unsavedSync.ts`.
* The Autopilot edition shares the guard. Its forms report with `useReportUnsaved` (`renderer/src/lib/unsaved.ts`): a project's setup and a value typed
  for one of its variables, a provider being added or changed, and a typed key or board of an integration (`e2e/autopilot.mjs`).
* A system that ends the app politely (a logout, `SIGTERM`) meets the same question while something is unsaved.

## Alternatives considered

* **`beforeunload`**: comes after the services stopped.
* **Stopping the services later** (`will-quit`): the page could then ask, but the update would already be installed, and the app would show the browser's own wording.
* **A Save button in the question**: a save can fail or need its own answer (a project that moves folder), so it belongs on the page. Cancel goes back to it.
* **An in-app dialog**: needs a page that answers, and quitting must work when the page does not.
