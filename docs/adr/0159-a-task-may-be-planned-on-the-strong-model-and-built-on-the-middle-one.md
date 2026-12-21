# ADR-0159: A task may be planned on the strong model and built on the middle one

* Status: Accepted
* Date: 2026-12-21

## Context

In a head-to-head on one task the autopilot's `implement` step took 155 turns on the strong tier and cost $5.92 of a $7.21 run, while a
session that designed on the strong model and built with the middle one cost $2.67 in all. The same run showed two more gaps: the
end-to-end specs that cover the screens a change touches were not run, because none of them had been *changed* ([ADR-0156](0156-the-app-runs-the-end-to-end-specs-a-change-touches.md)), and an
agent's refused commands were recorded without saying which program it kept trying.

[ADR-0100](0100-limited-sub-agents-and-a-model-per-role.md) puts the strong tier on building, and [ADR-0129](0129-a-task-tells-what-it-used-and-can-be-written-to.md)
chose to keep the model out of the choice of review categories. Neither is reversed here.

## Decision

* **An option, off by default: `ProjectConfig.planThenBuild`.** Nothing changes for a project that does not switch it on. It needs to be
  measured on real tasks before it becomes a default, and the settings page says so.
* **Sizes.** On M and L the factory gets a `plan` step (kind `plan`, strong tier, medium effort, read only) before `implement`, and `implement`
  runs on the middle tier (`build` role) and reads `{{steps.plan.output}}`. On S, `implement` runs on the middle tier without a plan. XL is
  cut into slices ([ADR-0142](0142-only-xl-tasks-are-built-in-slices.md)) and is left as it was.
* **What the plan says.** Files to change, what the task leaves open decided in the way that keeps what exists and sends the least, one line for
  each acceptance criterion (where it is done, which test shows it), the tests to write in each layer, and the existing end-to-end specs
  that cover the screens it changes. It ends with a `build-plan` block (`shared/build-plan.ts`): `e2eSpecs` and `decisions`.
* **The plan is hostile text.** `parseBuildPlan` keeps a spec only as a safe relative path (no `..`, no segment that starts with `-` or `.`,
  no spaces), caps and cleans every line, and ignores a block that is not JSON. Nothing in it becomes a command or a template.
* **Planned specs join the changed ones, and never replace them.** `EngineHost.changedSpecs(factory, base, planned)` gives the host both
  lists. `core/changed-specs.ts` runs the planned ones through the same `changedSpecArgs` filter (an end-to-end spec file under an end-to-end
  folder) and the same check on disk (`resolveProjectPath`: a real file inside the folder, not a link) as git's paths, before any of it is an argument.
* **A refused command names its program.** `policy.decision` carries `program` on a denial: the file name of the first word of the command, only
  when it is one plain word. Its arguments, paths and anything that could hold a secret never leave the call. The refusal already lists the
  allowed commands ([ADR-0151](0151-test-scripts-are-found-by-what-they-are-and-the-model-is-told-what-it-may-run.md)).

## Consequences

* A project can try planning first and compare cost and time with the same task run both ways. Until that is measured, it stays off.
* The strong model is still paid for the plan. The saving is only real when the build is most of the turns, as it was here.
* A plan that is wrong is built faithfully. The verification and the criteria ([ADR-0161](0161-a-review-answers-each-criterion-of-the-task.md)) are what catch it.
* Not done here: the plan's `decisions` are in the run's record but not yet in the pull request's description.

## Alternatives considered

* **Make it the default.** It would reverse ADR-0100 without a measurement of quality.
* **Let the plan pick every spec to run.** A model's list would replace what git says changed. It only adds, and the host checks each file.
