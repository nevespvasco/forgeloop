# ADR-0052: Autonomy policies

* Status: Accepted
* Date: 2026-12-06

## Context

How much a run may do without a person was spread over fixed rules: a command step asks unless the factory trusts commands
([ADR-0010](0010-command-steps-approval-and-trust.md)), a pull-request step always asks
([ADR-0033](0033-opening-a-pull-request-from-a-run.md)), the ask-first command list always wins
([ADR-0034](0034-cli-command-access.md)), budgets are checked between steps ([ADR-0011](0011-cost-as-user-priced-estimates.md)),
and schedule and CI runs only propose ([ADR-0031](0031-cli-providers-may-edit-the-project.md)). Each is a good default.
None can be relaxed by someone who has set up their own checks and wants runs to carry on alone, and each new agent
integration would have had to grow its own copy of these rules.

## Decision

* One **autonomy policy** (`AutonomyPolicySchema`) groups every switch: command and tool permissions, files, terminals,
  gates, budget, what happens when nobody is there, loops. Every group defaults to what the app did before.
* Three presets (`shared/autonomy-helpers.ts`): **supervised** (today's behaviour, the default), **guarded** (changes shown as a
  diff first, "always allow" for the run) and **autonomous** (own worktree, steps and pull requests approved once the user's
  `checks` pass, a question nobody can answer is refused). Changing any switch makes it **custom**.
* The policy lives on the factory (`factory.autonomy`) or as the app default (`settings.autonomy`); the run freezes the one it
  started under (`run.autonomy`). A `supervised` run stores nothing, so it is byte-for-byte what it was.
* `core/policy/decide.ts` is one pure function: `decide(request, context) → allow | deny | ask | inherit` with a stable
  `ruleId`. `inherit` means "no opinion": the step's own gate, or the pull-request approval, stays as configured.
  Every automatic decision becomes a persisted `policy.decision` event (rule id and request kind only, never a secret or the
  command text).
* The ask-first list wins over "always allow" and over every level. A command line is judged **part by part** (`&&`, `;`, `|`,
  `` ` ``, `$(…)`); a part with redirection or substitution is never covered by an allowed prefix.
* `auto-when-checks-pass` runs the policy's `checks` (`core/policy/checks.ts`: split into a program and arguments, no shell, the
  project folder as cwd). With no checks, or a failing one, a person is asked; when nobody is there the step stops, rather
  than waiting forever.
* A **kill switch** ("Pause autonomy", `core/policy/kill-switch.ts`, `api.autonomy`) is read at every question: while on, every
  decision becomes `ask`, or a refusal for unattended runs. It resets when the app restarts.
* "Always allow" is remembered **for the rest of the run, in memory** (`permissions.allowAlways: 'run'`), keyed by tool and exact
  text. It is never stored on disk and never applies to an ask-first command.
* The policy is **machine-local**: never exported, never in a flow file or template, and reset to `supervised` on import
  unless the user turned on `settings.acceptImportedAutonomy`. That switch is itself one of the safeguards the user may turn off.
* A gate caused by a skill whose content is not trusted ([ADR-0020](0020-skills-untrusted-instructions.md)) is **not** settled by
  the policy: trust of content is a separate decision.

## Consequences

* The invariants in AGENTS.md become **defaults of the supervised preset**, not hard limits. The user may relax each of them
  (including the pull-request approval and the ask-first list) and the editor lists plainly what a policy switches off.
  What stays fixed: secrets never leave the secret store, the Electron hardening, and the rule that anything that came from a
  model, a file or the UI is untrusted.
* Wired in this step: step gates (before and after), the pull-request approval, and a CLI provider's tool questions. The `push`
  request, the file and terminal requests, the per-step budget and the mid-stream check exist in the contract and in `decide`,
  and are wired by the ACP work that needs them.
* Schedule and CI runs still get no edits or commands unless the factory opted in (`unattendedCommandAccess`); the policy decides
  *what happens to a question*, not whether a run may edit at all.
* Tests: `tests/policy-decide.test.ts` (the matrix), `tests/engine-autonomy.test.ts` (gates, tool questions, always-allow,
  kill switch, unattended), `tests/autonomy-portability.test.ts` (never exported, reset on import).

## Alternatives considered

* Keep the rules fixed and add switches one by one: each integration would still carry its own copy of the rules.
* Store the policy in the exported factory: a file someone else wrote could then run itself. Rejected, as for `commandAccess`.
* A global "yolo" switch: no way to say which safeguards are on, and nothing to audit.
