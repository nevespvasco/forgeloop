# ADR-0031: CLI providers may edit the project on attended runs

* Status: Accepted
* Date: 2026-12-03

## Context

A CLI provider runs inside the project folder ([ADR-0006](0006-provider-abstraction.md)). An agent CLI such as `claude -p`
sees a real repository, reaches for its own edit tools, and, with nobody at the keyboard to approve them, is refused every
write. The step then ends with an answer such as "I couldn't make any change: every edit was refused", and the user gets
no change and no proposal. [ADR-0009](0009-artifact-application-safety.md) assumed a model only proposes files in fenced
blocks; an agent CLI does not behave like that unless it is told to, or allowed to edit.

## Decision

* A CLI provider has optional `editArgs`: extra arguments that let the tool edit files in the project folder. The presets
  ship them (`--permission-mode acceptEdits` for Claude, `--sandbox workspace-write` for Codex, `--approval-mode auto_edit`
  for Gemini). A saved provider without them gets the preset's; an empty list means "read-only" and is kept.
* The engine allows edits (`allowEdits`) only when the factory has a project folder **and** the run was started by a
  person (not `schedule` and not `ci`). The provider adds `editArgs` only then; the step records `cliEdits`, shown in the
  run as "Edits files".
* In every other case a CLI that runs inside a project is told it cannot modify files and must propose each file in a
  fenced `file=` block, so the user sees the usual **Apply to project** diff instead of a refusal.
* Unattended runs keep [ADR-0022](0022-following-pull-request-checks-and-proposing-fixes.md) and
  [ADR-0021](0021-pushing-a-fix-to-the-pull-request-branch.md): a fix run only proposes.

## Consequences

* For an attended run the CLI's own edits skip the app's diff-and-confirm step and its path checks: confinement is the
  tool's own working-directory rule and sandbox. The Git panel and `{{diff}}` show what changed. API providers are
  unaffected and still only propose.
* Codex's and Gemini's flags come from their documentation and were not run against the real tools; the Claude flag was
  checked against `claude --help`. Provider code is tested with fake CLIs, so these need a manual try when a tool changes.
* Tested in `tests/providers.test.ts` (argv, folder and permission conditions, the read-only note), `tests/provider-store.test.ts`
  (defaults and a user's empty list) and `tests/engine.test.ts` (manual, rerun, resume, schedule, CI, no folder).

## Alternatives considered

* Keep CLIs read-only always: preserves ADR-0009 for every provider, but makes agent CLIs far less useful and is not what
  was chosen.
* A hard-coded permission flag: breaks as soon as a tool renames it; user-editable `editArgs` can follow.
