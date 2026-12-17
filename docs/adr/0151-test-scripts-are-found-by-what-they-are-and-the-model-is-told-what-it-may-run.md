# ADR-0151: Test scripts are found by what they are, and the model is told what it may run

* Status: Accepted
* Date: 2026-12-17

## Context

[ADR-0150](0150-checks-that-fail-on-the-base-are-not-the-tasks-and-get-a-task-of-their-own.md) lets a task run the project's own test scripts
while it works, found by one name pattern (`test` or `e2e`, with at most one more word). A real project has `test:e2e`, `test:e2e:mobile`
and `test:e2e:desktop`; only `test:e2e` matched. The name test was also a substring test, so `ui` matched `build` and `dev` matched `device`.

The model was never told the list. The autonomous policy refuses every command that is not on it, so a task on that project tried
`npm run build:web`, `npx playwright test …` and `npm run test:e2e:update-snapshots`, was refused each time (`commands.unmatched`),
and never tried `npm run test:e2e`, which was allowed. The pull request opened with the end-to-end spec unrun. The refusal said only
`Refused by the autonomy policy (commands.unmatched).`

## Decision

* **A script is a plain test run by what it is.** `isPlainTestScript` (`core/editions/autopilot/commands.ts`) says yes when a whole word of its
  name is a test word (`test`, `e2e`, `unit`, `smoke`, `playwright`, …) or its text starts a known runner (`playwright test`, `vitest run`, `jest`, …),
  and no when a whole word of its name (`update`, `snapshot`, `ui`, `watch`, `install`, `report`, `fix`, `write`, `dev`, `deploy`, …) or
  its text (`--update-snapshots`, `-u`, `--ui`, `--watch`, `--headed`, `--debug`, `show-report`, `codegen`, a bare `vitest`) says it writes,
  opens something or never ends. The text is read only to classify; the command stays `npm run <name>`. At most 12 are kept.
* **The model is told what it may run.** `commandNotice` puts the allowed lines, how to pass arguments (`-- <arguments>`) and what never to
  call yourself into every `generate` and `refine` step of a task or fix factory, loops and slices included. Every line already passed
  `SAFE_TOKEN` and `isValidCommandPattern`.
* **A refusal says what is allowed.** `commands.unmatched` at the `allowed` level now answers
  `Refused by the autonomy policy (commands.unmatched). Allowed commands: …` (at most 20, from the run's own list).

* **A project can tune the result.** `EditionProjectConfig.testScripts` (`allow`, `block`; script names, empty by default) takes a found script away
  or adds one that exists in `package.json`. It is read when a task starts, like the detection, so a saved project needs no migration: a config
  without the field parses to two empty lists. Names are checked (`scriptName`), so none can carry a space or a shell character into a command
  pattern. The setup page shows what is allowed now and edits both lists. Machine-local, never exported.

## Consequences

* A project's end-to-end variants (all, mobile, desktop, one browser) run while a task works, without a list of names to keep.
* **Known gap, unchanged by this ADR and now easier to reach:** a listed prefix accepts any arguments, so `npm run test:e2e -- --update-snapshots`
  is allowed. A script named for updating is never listed; its flag passed to a listed script is not checked. Only a worktree is written.
  A later change can refuse these flags in the arguments of the extra-test lines.
* Heuristics can miss a test script with an unusual name and text, or list one that opens a window with a flag not in the lists above. The
  lists are in one place and tested against a real project's scripts (`tests/prerequisites.test.ts`).
* The checks the verification runs are not changed: the end-to-end suite is still not one of them, so a pull request can still open with it
  unrun. Running the specs a diff touches from the app itself is a separate decision.

## Alternatives considered

* **Allow every script of `package.json`.** Rejected: `deploy`, `release`, `db:reset` and the formatter's write script are in the same list.
* **Allow `npx playwright test` and `npm run build:web` as prefixes.** Rejected: it hands the model the runner with every flag, and the
  project's script already knows its own build step.
* **Tell the model only in the refusal.** Rejected: the first wrong guess is a lost turn, and the model can plan around a list it has.
