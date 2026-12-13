# ADR-0118: Files read again every pass, a check that cannot run is a failing round, and a check that refuses a server it did not start

* Status: Accepted
* Date: 2026-12-13

## Context

An audit of the Autopilot flow found three defects that live in the shared engine, so the fix has to be safe for the assisted app too
(ADR-0093). They amend ADR-0103 (the verify loop) and ADR-0065 (running the app).

* **`{{files}}` was read once per run.** In a verify loop with an API provider, the `fixes` step proposes whole files from the project as it
  was before `implement`. It could undo that work, and the task coverage then failed round after round.
* **A device step that failed ended the run.** `produceDevice` throws `Stop('failed')`, which neither `runSteps` nor `runLoop` catches. A
  dev server that took longer than its ready timeout, or an emulator that would not boot, killed the run in round 1, although the loop is
  built to give each round another chance (the "did not finish" branch of `verificationResults` was dead for device steps).
* **The UI check could pass against the wrong server.** `startWeb` reuses any server that already answers the address. A dev server of
  the user's, or one left running for another task's worktree, made the check pass, and its screenshot went into the pull request.

## Decision

* **`resetFiles`**, next to `resetDiff`. `runLoop` calls it at the start of **every pass of every loop** (verification rounds and slice
  passes are loops). `{{files}}` is still computed lazily and only when a prompt mentions it, so a pass whose prompts do not use it reads
  nothing, and a pass where nothing changed gets the same text as before. The `fixes` step of the autopilot template also gets the current
  `{{diff}}`, so it builds on its own earlier work.
* **A failing check is a failing verdict, in a verified loop only.** `Stop` has an optional `asVerdict` flag, set by `produceDevice` on
  every failure that is not a cancellation. `Ctx.verified` is true inside a pass of a `stopWhenVerified` loop (and reset by a plain loop
  nested inside it). `runSteps` swallows a leaf's `Stop` only when all of these hold: the context is verified, the step has `verifies`, the
  stop is `failed` with `asVerdict`, and the run was not aborted. The step run is already `failed` with the reason, so
  `verificationResults` reports "<title> did not finish: <reason>" as that category's finding, the later steps of the round still run, and
  the next round gets its chance. Cancelling, a rejected approval, an autonomy-policy denial, a budget stop and every other failure still end
  the run. A device step in a parallel group keeps ending the run (the group aborts its siblings): not a case that exists today.
* **`WebRunConfig.refuseReuse`** (optional, additive; absent means today's behaviour). When set, `startWeb` takes an existing server only
  when this run started it from this folder (`owner` is this run, same `cwd`), which is the second round of the same check. Any other
  running entry of the project, and any address that already answers with nothing of ours behind it, fails the step with
  `Port in use: …` (a `WebStartError`, phase `start-server`). Nothing is started and **nothing is stopped**: the rule of ADR-0065 that a
  server we did not start is never stopped now also covers another run's server, which a refusing start does not replace. Only the
  Autopilot edition's `webCheck` sets it. The assisted app's "Run the app" keeps reusing a server the user already has.

## Consequences

* The attended app gets the same three improvements where it uses the same shapes: a loop whose steps apply files sees them in the next
  pass; a verified loop with a UI check survives one bad start.
* `refuseReuse` reaches the config as a plain optional boolean: it travels with a factory like the other web settings and can only make a
  check stricter, so import needs no reset.
* One more `files` read per pass for a prompt that uses `{{files}}`: the price of correct input, and zero when none does.
* Tested in `tests/engine.test.ts` (files per pass, the verdict rules including cancel, gate rejection and non-verified loops) and
  `tests/app-run.test.ts` (refusing the user's server and another run's, reusing this run's own).

## Alternatives considered

* **Catch every `Stop` of a verifying step.** It would turn a policy denial or a rejected gate into a retry of the same question. Only
  the check's own failure is a verdict.
* **Reset `{{files}}` only in verified loops.** The slice loop of a large task is not verified, and has the same defect.
* **Make `refuseReuse` the default.** A person who already runs their dev server expects "Run the app" to use it (ADR-0065).
