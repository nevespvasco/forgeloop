# ADR-0085: Project autopilot: from an assigned task to a green pull request, unattended

* Status: Superseded by [ADR-0110](0110-forgeloop-is-attended-only.md) for the assisted app. The autonomous edition ([ADR-0093](0093-a-second-edition-in-the-same-repository.md)) keeps the trigger, verification and push machinery.
* Date: 2026-12-11
* Amends: [ADR-0021](0021-pushing-a-fix-to-the-pull-request-branch.md) (a fix may be pushed without a confirmation, only
  under autopilot), [ADR-0022](0022-following-pull-request-checks-and-proposing-fixes.md) (a second kind of background
  polling). [ADR-0082](0082-home-composer-drafts-a-factory-for-review.md) is amended only by the optional phase 6.

## Context

Each piece of "take my task and deliver it" exists, but a person has to join them:

* The Notion board (ADR-0016) lists the 50 most recently edited pages of one database. It cannot tell which ones are the
  user's, and nothing reads it unless the user opens *My work*.
* A run can be about a work item (`origin`, `{{item}}`), but only a person starts it.
* The `autonomous` preset (ADR-0052) approves gates and the pull request once the policy's `checks` pass. Questions
  (ADR-0061) take the suggested answer only when nobody is there (`schedule`, `ci`). A run the user started waits for them.
* Following checks and fix runs (ADR-0022, ADR-0039) only *propose*. Applying, committing and pushing a fix is confirmed
  each time (ADR-0016, ADR-0021). `decide({ kind: 'push' })` exists but is not wired into that path (ADR-0052).

People who trust a project enough want to say once: "work my assigned tasks on your own and stop when the pull request
is green". That must stay a deliberate per-project choice. It must not become the way the app behaves by default.

## Decision

### One switch per project, off by default

* `Project.autopilot` is an optional field (additive, no `SCHEMA_VERSION` bump). Projects are never exported (ADR-0043),
  so autopilot is machine-local. Nothing an import, a flow file or a template carries can turn it on.
* It holds:
  * `enabled`, default `false`;
  * `source`: the work source to read, Notion first. The design works on `WorkItem`, so GitHub and Linear can follow;
  * the Notion filter: `assigneeProperty` (a people property), `assigneeUserId`, `statusProperty` and `readyValues`;
  * `factoryId`: the one factory that does the work;
  * `intervalMinutes`: at least 15, default 30;
  * `maxConcurrent`: fixed at 1 in this ADR.
* Turning it on is a dialog that lists, in plain words, every safeguard it turns off for this project (see *What it
  relaxes*). Turning it off stops intake at once. Runs already going finish under the rules they started with.

### "Only my tasks" is an explicit filter

* A Notion integration token's `/users/me` is the bot, not the person. "Mine" therefore cannot be inferred. The user picks
  their Notion user once from the workspace's users (`GET /users`, parsed with a schema like every other payload). They
  also pick the people property that holds the assignee.
* Intake queries the database with `assignee contains <userId>` and `status ∈ readyValues`. The filter travels as JSON in
  the request body, never in a path. A page that matches but is archived, or whose ids or URL fail the existing checks,
  is skipped as `listBoard` already does.
* With no user or no ready status chosen, autopilot cannot be enabled. "Every recently edited page" is never a fallback.

### One reviewed factory does the work (phases 1–5)

* The project names **one autopilot factory**. The user reviewed it once, and it is where the trust lives:
  * its policy is `autonomous`: `gates.steps: auto-when-checks-pass`, `gates.pullRequest: auto-when-checks-pass`,
    `gates.push: auto`, and its own worktree;
  * `unattendedCommandAccess` and `trustCommands` are set on it by the user. Its command steps are text the user saw;
  * it ends in a `pull-request` step whose `afterOpen` follows the checks with `autoFix` on.
* Each task is **input, not a factory**. The run gets `origin = { source: 'notion', pageId }`, the page reaches prompts
  only through `{{item}}` as third-party text, and `input` is a fixed sentence in code.
* Enabling checks the factory and refuses, with the reason, when:
  * a model step has `askQuestions` with `whenNobodyAnswers: 'wait'` (the run would stall for ever);
  * there is no `pull-request` step;
  * `afterOpen.autoFix` is off;
  * the policy has no `checks` (nothing would ever pass `auto-when-checks-pass`).
  Device steps keep asking unless the factory trusts commands, as today.

### Verification is stronger, chosen per task, and repeated until it passes

Nobody looks at the work before the pull request opens, so an autopilot run must verify more than a run a person watches.
Which kinds of verification apply depends on the task. They combine, and they repeat until they all pass in the same round.

**Categories.** A fixed list in code (`VERIFICATION_CATEGORIES` in `src/shared/verification.ts`, Zod-free):

| Category | Always? | What it checks |
| --- | --- | --- |
| `baseline` | yes | The project's own checks pass (the policy's `checks`: typecheck, tests, lint). New behaviour comes with new tests. |
| `security` | no | A security review of the diff: input handling, secrets, injection, auth, file and process access. It uses trusted security skills if the project has them. |
| `ui` | no | The app is started with *Run the app* (ADR-0065) and screens are captured. A review checks layout, states (loading, empty, error), keyboard access and labels against the captures. |
| `data` | no | Persisted shapes, migrations and backward compatibility: old data still loads, and changes are additive or migrated. |
| `api` | no | Public contracts (APIs, IPC, CLI flags, file formats) stay compatible, or the break is deliberate and documented. |
| `performance` | no | Hot paths, loops over large inputs and startup. A benchmark command runs if the factory has one. |
| `dependencies` | no | Added or upgraded packages: why each is needed, licence, maintenance, known advisories. |

The list is closed. A model cannot invent a category, and an unknown name is dropped.

**Choosing the categories.** The run's set is the union of three sources, and a source can only add:

1. *Rules in code* (`classifyByRules`) look at the task text and, after implementation, at the paths in the diff. For
   example: words such as auth, token, password, permission or upload, or paths under `src/main`, `src/preload` or
   `**/auth/**` → `security`; `.tsx`, `.css`, `components/` → `ui`; schema, migration, `*.sql` → `data`;
   `package.json` dependencies → `dependencies`. Each project can add its own path globs and words per category.
2. *A classification step* at the start of the run. The model answers in a fenced `verification-plan` block: a list of
   category names, each with a one-line reason. The block is parsed like follow-ups (ADR-0084): capped, unknown names
   dropped, a malformed block ignored.
3. *A second pass on the real diff* after implementation. A task that said "fix the button" but changed token handling
   still gets `security`.

`baseline` is always in the set. Nothing can remove a category once it is added. The final set and the source of each
category are recorded in one persisted `verification.planned` event, and Home shows them on the run.

**Suites live in the reviewed factory.** Each category is a *suite*: steps in the autopilot factory marked with
`verifies: '<category>'`. The user reviewed them once, with their commands, prompts and skills. A run uses only the
suites its set selected, and skips the others. If the set needs a category the factory has no suite for, the run stops
before the pull request and says which suite is missing. A required check is never skipped silently. A built-in
*Autopilot* template ships one suite per category as a starting point.

**The loop.**
* Implementation is followed by a verification loop (the existing `loop` step, `maxIterations` default 3, at most 10).
* Each round runs **every** selected suite, not only the ones that failed last time, because a fix for one category can
  break another. Suites that do not depend on each other may run in parallel.
* Each review suite ends with a fenced `verification` block: `{ category, verdict: 'pass' | 'fail', findings: [...] }`.
  Only an explicit `pass` counts. A missing or malformed block is a `fail` (marked `unjudged` since [ADR-0122](0122-a-reviewer-that-gave-no-answer-is-not-a-finding.md): it stops the loop instead of sending a fix). A command suite passes only on exit code 0.
* When anything fails, a *refine* step gets all the findings of that round, grouped by category, and changes the code.
  The next round starts.
* The loop ends when **all selected categories pass in the same round** and the project's checks are green.
* The reviews should use a different model, or a different provider, from the one that wrote the code, when one is
  configured (ADR-0063). The factory check warns when they are the same.

**When it does not get there.** If the rounds run out, or the budget is reached, the pull request is **not** opened. The
record becomes `not-good-enough` with the findings that were still open, per category, and shows under *Needs you*.
*Resume* (ADR-0074) continues from the last round.

**CI fix runs keep the set.** A fix run started from failing checks reruns `baseline` plus the categories the original
run selected (frozen on the record). A CI fix therefore never skips the security or UI review that the task needed.

### Autopilot runs are unattended

* A new `RunTrigger`, `'autopilot'`, counts as unattended wherever `schedule` and `ci` do (`engine.ts`, `run-access.ts`).
  Questions then take the suggested answer (ADR-0061, `auto: true` in the event). Gates and the pull request go through
  `decide` with `attended: false`.
* Runs start through `RunManager` with `requestId = autopilot:<projectId>:<pageId>`. The existing request-id rule makes a
  second start for the same task a no-op.
* A machine-local `autopilot.json` (atomic writes, `fs-util.ts`) keeps one record per `pageId`: run id, pull request,
  verification categories, state (`running`, `not-good-enough`, `waiting-checks`, `green`, `failed`, `gave-up`). A task with a record is never started again. *Retry*
  in the UI clears a record by hand.

### What it relaxes, and how far

* **Background polling** (AGENTS.md, ADR-0022). Intake is a second kind of poll:
  * only while the app is open, only for projects with autopilot on;
  * one database query per interval, at least 15 minutes apart, through `ApiHttp`;
  * missed intervals are skipped, like the scheduler.
  The AGENTS.md network paragraph lists it next to followed pull requests and the update check.
* **Pushing a fix** (ADR-0021). The CI fix path asks `decide({ kind: 'push' })`. Only an autopilot run whose frozen policy
  says `gates.push: auto` gets `allow`. Every other run keeps the confirmation. Under autopilot, applying, committing and
  pushing the fix's files to the branch the run itself opened happens without a dialog, still through `artifacts.ts` and
  `gitPush` (`execFile`, validated ref). It never pushes to any other branch, never force-pushes and never merges.
* **Nothing is written to Notion** in this ADR: no status change, no comment with the link. Duplicate work is avoided by
  the local record, not by editing the task. Writing back can come later through the previewed publish path.

### Stop conditions

* "Pause autonomy" (the kill switch, ADR-0052) also stops intake. While it is on, no new task starts and running ones ask
  as `supervised` would.
* The existing limits apply unchanged: the run budget, `dailyBudgetUsd`, the CI watch's `maxAttempts`.
* Only one autopilot run per project at a time. The next task waits for the next interval.
* **Done** means every selected verification category passed in the same round before the pull request opened, and
  the watched pull request's checks are all green. The record becomes `green`. A Slack post follows if the
  user turned Slack on (ADR-0083). The pull request is never merged.
* **Gave up** means a budget was reached, attempts ran out, a step failed or a gate was denied. The record says why, and
  *Needs you* on Home shows it.

### Optional phase 6: one drafted factory per task

* Instead of a fixed factory, `planner.proposeSetup` drafts one per task, in the project. This amends ADR-0082, but only
  for autopilot: the draft is created without the review dialog.
* The draft's safety switches never come from the proposal. Policy, `trustCommands`, `unattendedCommandAccess` and
  `afterOpen` are copied from the project's reviewed autopilot factory. Command steps the model proposed stay gated: the
  run waits on them, which shows up as *Needs you*. Only trusted skills are kept.
* It ships only if phase 5 proves the fixed factory too rigid.

## Consequences

* With one switch and one reviewed factory, a ready task assigned to the user becomes a pull request with green checks
  without anyone touching the app. Every decision is still a `policy.decision` or `questions.answered` event in the audit
  trail.
* **Notion text now steers an unattended agent that can edit and run trusted commands.** Anyone who can edit that page
  can steer it. The assignee and status filter narrows who that is; it is not a guarantee. The page stays `{{item}}`
  (single-pass, never a command, never in a path), skills stay pinned and trusted, and the agent stays inside its
  worktree. The enable dialog says this in plain words.
* Model mistakes reach a pushed branch without a human look. The pull request itself is the review: nothing merges.
* New things to keep true, with their tests:
  * `tests/policy-decide.test.ts`: `push` under the autopilot trigger; supervised and guarded still ask;
  * `tests/engine-autonomy.test.ts`: the `autopilot` trigger is unattended; questions take the suggestion; the kill switch
    stops intake and decisions;
  * `tests/ci-fix.test.ts`: the auto push goes only to the run's own branch, never under another trigger;
  * `tests/notion.test.ts`: the filter body, users parsing, and that the query is never built without a user and a status;
  * `tests/verification.test.ts` (new): the rules per category; the union only adds; `baseline` is always there;
    unknown names are dropped; a missing or malformed verdict is a `fail`; the loop reruns every suite and ends only
    when all pass in one round; when rounds run out no pull request opens; a missing suite stops the run; a CI fix run
    keeps the frozen set;
  * `tests/autopilot.test.ts` (new): one record per page, concurrency 1, the interval, refusals at enable time;
  * `tests/api-contract.test.ts` plus the mock: the settings shape and enable refusals;
  * e2e: enable, a fake Notion server, one run to an opened pull request against a fake GitHub.

## Alternatives considered

* **A model-drafted, fully trusted factory per task, from day one.** It would run shell text a model wrote, with nobody
  watching. Rejected as the starting point; phase 6 keeps the draft but takes the trust from a reviewed factory.
* **Inferring "mine" from the token.** The token is a bot, so this is impossible with Notion. Using last-edited-by would
  pick up any page the user touched.
* **Marking the Notion task "In progress" to avoid repeats.** That is an automatic write to a third-party service with no
  preview, which the integrations rule forbids. The local record does the same job.
* **An app-wide switch.** Trust is about one codebase, its checks and its CI. A per-project switch keeps it narrow.
* **Answering questions with the suggestion in attended runs too.** This changes every manual run. A separate trigger
  keeps the change to the runs the user opted in.

## Plan

1. **Notion filter and records.** `NotionClient.listUsers`, `queryAssigned(filter)`, the `Project.autopilot` schema, the
   `autopilot.json` store. Tests: notion, store.
2. **Trigger and factory checks.** `RunTrigger 'autopilot'` treated as unattended; `autopilotIssues(factory)` for the
   enable-time refusals (`projects.save` keeps the stored `autopilot` unchanged, so it can only be switched on through the
   checked method); contract and bridge methods (`projects.setAutopilot`, `autopilot.status`, `autopilot.retry`);
   the mock API. Tests: engine-autonomy, api-contract.
3. **Verification categories and the loop.** `src/shared/verification.ts` (categories, `classifyByRules`, block parsers);
   `Step.verifies`; the classification step, the second pass on the diff, the `verification.planned` event; suite
   selection and the all-pass stop in the loop; the *Autopilot* template with one suite per category; per-project
   globs and words. Tests: verification, engine loop; e2e with a fake provider that fails one category once.
4. **Push without a dialog under autopilot.** Wire `decide({ kind: 'push' })` into the CI fix apply-commit-push path, with
   the branch check. Tests: policy-decide, ci-fix; e2e.
5. **Intake loop and UI.** A per-project timer in core, started by `createAppServices`, honouring the kill switch,
   concurrency and budgets; the project's *Autopilot* panel with the enable dialog; records on Home under *Needs you*;
   README, `docs/architecture.md`, AGENTS.md (polling and push paragraphs). Tests: autopilot; e2e.
6. **(Optional) a drafted factory per task**, as described above, after phase 5 has been used for a while.

## Implementation notes

Phases 1 to 5 are built; phase 6 is deliberately left out until autopilot has been used for a while.

* A task's verification set is frozen on the run (`Run.verification`) and on the record (`categories`), so a CI fix run
  repeats the checks the task needed. The set only grows: the code rules, the model's `verification-plan` block and the real
  diff paths can add a category, never remove one.
* A verified loop (`stopWhenVerified`) fails the run with an error that starts with `VERIFICATION_ERROR_PREFIX` when a
  chosen category has no suite or the rounds run out. That is how the record becomes `not-good-enough` and why no pull
  request opens.
* A fix run for an autopilot pull request starts as an `autopilot` run in the work run's worktree. When it finishes, the
  app applies its proposed files, commits and pushes through `decide({ kind: 'push' })`; a policy that does not say `auto`
  refuses, and the fix waits for a person as before.
* Known limit: a fix factory whose pull-request gate is `auto-when-checks-pass` runs its checks before the proposed files
  are applied, so a red check there stops at the gate (it fails safe and shows under *Needs you*). Give the fix factory a
  command step that runs the checks after the edits instead.
* `gates.push` is chosen in the autonomy editor (*Pushing a fix*). No preset sets it to `auto`, not even *Autonomous*:
  pushing without a dialog stays a separate, deliberate choice on the fix factory.
* Switching on also needs the app-wide GitHub switches the pull requests depend on: GitHub itself, *Follow pull request
  checks* and *Allow fixing failing checks* (Settings → Integrations → GitHub → Pull request checks). Without them a pull
  request opens and is then never followed or fixed, so `autopilotSettingsIssues` (in `shared/autopilot-helpers.ts`, called
  through `autopilotIssues` by the core service and the `dev:ui` mock) refuses with one sentence per missing switch. Like the
  factory checks, it is looked at again before each task starts, so switching one off later stops new tasks.
* The Autopilot panel lives on the project's *Workspace* tab. Home lists tasks that stopped (`not-good-enough`, `failed`,
  `gave-up`) under *Needs you*.

Amended by [ADR-0109](0109-obsidian-vault-integration.md): a project's tasks may also be notes in a local Obsidian vault (read-only here, the polling is a capped local folder scan, and the assignee is required).
