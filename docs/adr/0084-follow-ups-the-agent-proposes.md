# ADR-0084: Follow-ups the agent proposes: written down, never started by the run

* Status: Accepted
* Date: 2026-12-11

## Context

A model or agent working on one step often notices work that is not its task: a bug next to the one it fixed, a test that
should exist, a refactor that belongs in its own pull request. Today that is only text in the step's output. Nothing reads
it, so it is lost in the history unless someone reads every answer. Worse, an agent with edit access (ADR-0031) may just do
the extra work, and it lands in the same branch and the same pull request as the task. The review gates are the only brake.

What exists does not fit:

* `askQuestions` (ADR-0061) and `human_ask` (ADR-0056) bring the answer back into the same step of the same run.
* `for-each` (ADR-0072) fans out inside one run, and skips `pull-request` steps in its body.
* Publishing (ADR-0016, ADR-0083) comments on an issue or pull request that already exists; it never creates one.
* Memory (ADR-0080) is for facts about the project, not a to-do list.

A run should therefore keep its scope, and what it chose not to do should become something a person can act on later.

## Decision

* **A model step (`MODEL_STEP_KINDS`) may set `reportFollowUps`.** When it does, a fixed rule (`FOLLOW_UPS_RULE` in `src/shared/follow-ups.ts`) is
  appended to its system prompt after rendering, like `QUESTIONS_RULE`, never templated. The rule asks the model to stay within
  the step's task and put any other work it would suggest in one fenced block whose info string is `followups`: a JSON array
  of `{ title, detail, reason }`. It is off by default. The planner's `generate` steps (`proposalToSteps`, as it already does
  for `askQuestions` on `plan` steps) and the `generate` steps of the built-in templates turn it on in code, not from model text.
* **The block is hostile model output.** `parseFollowUps` (Zod-free, shared by the engine and the renderer) takes the last
  well-formed block. It keeps at most 10 items per step and 20 per run, capping the title at 120 characters and the detail and
  reason at 2,000. It removes control characters, drops empty items and repeated titles, and drops unknown shapes. A malformed
  block is ignored and its text stays in the output.
* **Only the accepted answer counts.** A step can answer several times: "Try again", the retries, question rounds
  (ADR-0061). Only the block in the attempt the step finished with is read; earlier attempts leave nothing behind. Each
  iteration of a loop reports its own items, and the run keeps them without repeats, as it does for `for-each` copies.
* **Recording, not acting.** The parsed items go to `StepRun.followUps` (each with a stable `id`) and one persisted
  `step.follow-ups` event. The block is removed from the output that later steps read (`{{previous}}`,
  `steps.<id>.output`) and from what is applied or published. No gate opens, nothing pauses, and the autonomy policy is
  not asked, because nothing is about to happen. Each copy of a `for-each` reports its own items; the run's list is the
  union, without repeats, up to the run cap.
* **Only a person acts on a follow-up, from the run page.** These actions are offered, and none of them runs automatically,
  on a schedule, or from a policy:
  * **Start a run.** This opens the start dialog with a factory of the same project chosen (the current one by default). The
    input is pre-filled with the title and detail, and the person can edit it. `StartRunOptions.followUpOf`
    (`{ runId, followUpId }`) is checked against the stored run, and the new run records `Run.followUpOf`. The source run
    gets a `follow-up.started` event with the new run's id. The trigger stays `manual`. Because it is a run of its own, its
    `pull-request` step opens a pull request of its own.
  * **Draft a factory.** This opens Home (ADR-0082) with the text in the composer. Nothing new crosses the bridge.
  * **Create a GitHub issue**, when GitHub is on. A new publish target, `github-issue`, goes through the usual
    `previewPublish` → `publish(request, digest)` (ADR-0016). The title and body are re-derived from the stored run, never
    taken from the UI, and the body links the run's pull request if it has one. The repository is re-validated with
    `REPO_PATTERN`. The text is neutralised so model output cannot form an `@` mention, a `#` cross-reference or a link.
    `integration.published` is recorded after GitHub accepts it. Linear can follow the same path later.
  * **Dismiss.** A new bridge method, `runs.dismissFollowUp(runId, followUpId)`, listed in `BRIDGE_METHODS`, records
    `follow-up.dismissed`. The item stays in the audit trail and leaves the open list.
* **The pull request says what it left out.** When steps before the `pull-request` step reported follow-ups, the body that
  `core/integrations/pull-request.ts` builds in `prepare` (ADR-0033) gets a short "Left for later" list of titles, next to the
  run footer. It is built from the stored run, neutralised like the issue body, and kept inside `PR_BODY_LIMIT`. The list is
  part of the plan the person approves and of what is posted. Steps after the `pull-request` step cannot add to it.
* **Unattended runs** (`schedule`, `ci`, `acp`) record follow-ups the same way and act on none. The Slack summary
  (ADR-0083), when published, counts them and does not list them.
* **Where people see them**: a *Follow-ups* section at the end of the run page, a count on the run's row in History, and a
  *Follow-ups* tab in the Work page beside *Needs you* (ADR-0071). That tab cannot use the live run store, which keeps only
  the 20 latest finished runs, so older follow-ups would vanish. Instead it reads `runs.list` from local history, with a new
  optional filter, `openFollowUps: true`, alongside the existing `projectId`.

## Consequences

* Scope creep becomes visible and cheap to defer: the agent is asked to write extra work down instead of doing it, and doing it
  later is one press that starts a separate run and a separate pull request.
* The rule cannot stop an agent with edit access from changing more than asked; the review gates remain the guarantee.
* The persisted shapes change additively: `Step.reportFollowUps?`, `StepRun.followUps?`, `Run.followUpOf?` and three event
  types. The two events added after a run has finished go through `appendEvent`, the path `integration.published` already uses. `reportFollowUps` is step configuration and travels with a factory. It carries no permission, so
  `FACTORY_FIELD_POLICY` does not change.
* Creating an issue does not mark the follow-up as handled: it stays open until a run starts from it or it is dismissed.
* A new bridge path to create an issue widens the GitHub writes. It still needs a previewed, confirmed step and the
  *Issues: write* permission, which the settings page must name.
* The mock API gains follow-ups on its fake runs, and a scenario in `tests/api-contract.test.ts` covers start-from-follow-up
  and dismiss on both adapters.
* To be tested in `tests/follow-ups.test.ts` (parsing, caps, neutralising), `tests/engine-follow-ups.test.ts` (recording,
  stripping from later outputs, for-each union, unattended), `tests/run-manager-follow-ups.test.ts` (a `followUpOf` that does
  not match the stored run is refused), `tests/github-issue-publish.test.ts` (digest, body from the run, no mentions),
  `tests/pr-description.test.ts` and `tests/renderer-follow-ups.test.ts`.

## Alternatives considered

* **An MCP tool (`follow_up_add`) for ACP agents.** This is natural for an agent, but it only exists for ACP providers. The
  fenced block works for every provider. A tool can be added later, feeding the same `StepRun.followUps`.
* **Reading "Next steps" sections out of free prose.** Guessing at prose finds things that are not follow-ups and misses
  ones that are.
* **Starting follow-up runs automatically**, or as a `for-each` over the list. Model text would decide what runs and what is
  spent with nobody choosing, which is the swarm ADR-0072 refused.
* **Keeping them in memory.** Memory is read by every later run as context (ADR-0080); a to-do list there would steer unrelated
  runs.
* **Opening the follow-ups as extra pull requests from the same run.** A run has one working branch and one plan to review; a
  second change needs its own task, run and review.
