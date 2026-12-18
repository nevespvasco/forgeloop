# ADR-0156: The app runs the end-to-end specs a change touches

* Status: Accepted
* Date: 2026-12-17

## Context

In one autopilot run the model ran the end-to-end specs it had touched, and they passed. Every reviewer then reported "end-to-end not
run". The reviewers are right not to take the author's word: by design they never see the author's output (the `REVIEWER` rule in
`core/templates/index.ts`). The verification's own checks are lint, typecheck, format, test and build
([ADR-0150](0150-checks-that-fail-on-the-base-are-not-the-tasks-and-get-a-task-of-their-own.md)). The project's end-to-end suite is only
something the model may run while it works ([ADR-0151](0151-test-scripts-are-found-by-what-they-are-and-the-model-is-told-what-it-may-run.md)),
and ADR-0151 left running the specs a diff touches from the app itself as a separate decision. So nothing trusted said whether the
change's specs pass, and the pull request opened without saying either.

The spec list exists only at verification time. A command step's text is literal and never templated
([ADR-0010](0010-command-steps-approval-and-trust.md)), so the list cannot be put into a command step's text.

## Decision

* **A new command step field, `Step.changedSpecs`.** On a command step it means: run `command` as an argument vector (`CommandRequest.argv`,
  never `sh -c`), with the end-to-end specs the run's change adds or changes appended as separate arguments. `command` must be plain
  tokens (`commandTokens`: `SAFE_ARG`, at most 20). The step takes no device target. The command text itself is still never rendered.
* **The list comes from git, through the host.** `EngineHost.changedSpecs(factory, base)` (`core/changed-specs.ts`) asks
  `gitChangedSince` for the paths that differ between the working tree and the merge base of `HEAD` and the run's base branch
  (`Run.workspace.base`), committed or not, plus untracked files that are not ignored, with deleted files left out. A fix run works on
  the task's branch, where the change is already committed, so a diff against `HEAD` alone would list nothing. A base that is not a
  valid branch name, or not a local or `origin` branch, falls back to `HEAD`. `execFile` only, `--` before paths.
* **Every path is hostile and checked three times.** `shared/changed-specs.ts` is pure. `safeSpecPath` keeps a plain relative path
  (`safeRelPath`: no `..`, no empty segment, shell-literal characters only, at most 200 characters) in which no segment starts with `-`
  or `.`, or is `node_modules`, `dist`, `build`, `out` or `coverage`. `isEndToEndSpec` keeps `*.spec.*` and `*.test.*` with a JavaScript
  or TypeScript extension, so `login.spec.ts.snap` is out, under a folder or with a name that has an end-to-end word (`e2e`,
  `playwright`, `cypress`, `acceptance`). `changedSpecArgs` removes repeats, sorts and caps the list at 40. The host then keeps only
  files that `resolveProjectPath` accepts: a real path inside the folder, and not a link. The engine filters the host's answer again.
* **Unit tests stay with the `test` check.** A `*.test.ts` outside an end-to-end folder is not handed to the end-to-end runner. The
  project's `test` check already runs it, and an end-to-end runner given a file outside its suite fails with "no tests found".
* **Which script.** `endToEndScript` takes the listed extra test scripts (ADR-0151, after a person's `allow` and `block`) whose name has
  an end-to-end word, and picks the plainest name first (`test:e2e` before `test:e2e:mobile`), then the order in `package.json`. The
  step's command is that script and `--`. That is the same form the model is told to use (`commandNotice`). A project with no such
  script gets no step. The setup page says which script it is.
* **Where it runs.** The edition adds the step (`changedSpecsStep`, id `changed-specs`) to the verification loop of the task and fix
  factories, right after `baseline`, with `verifies: 'baseline'`. It runs in every round, never remembered as passed (ADR-0116), and
  always after the protected files are put back (ADR-0126). The slice loop's checks are unchanged.
* **No spec, no run.** When the change touches no end-to-end spec, the step is skipped with fixed words (`NO_CHANGED_SPECS`), and the
  baseline step still carries the category. Missing host support, a git error, a command that is not plain tokens or a device target
  fails the step. Nothing is run in those cases, and the round does not pass.
* **Approval shows what runs.** The spec list is worked out before the step's gate, so an attended run asks about the whole line,
  `npm run test:e2e -- e2e/a.spec.ts`. The step run records the line (`StepRun.command`) and the list (`StepRun.specs`).
* **Who sees the result.** The task coverage review, the code review and the fix step read `{{steps.changed-specs.output}}` under a
  fixed heading that says the app ran the specs, not the author. The edition's factory builder adds this to their prompts, and the shared
  template is not changed. The pull request gets **End-to-end specs run by Forgeloop** (`changedSpecsRun`), built from the stored run:
  each path checked again as a code span, and the result in fixed words from the recorded exit code. Nothing the specs printed gets in.
* **Compared with the base the way ADR-0150 compares a check with no measurement: a failure is the task's.** The base is measured before
  the task changes anything, so there is no list yet, and an added spec has no base result to have. The step's verdict is the command's
  exit code (`commandVerdict`). The task touched these specs, so a failing one is the task's to fix.

## Consequences

* Reviewers and the pull request get a result they can trust for the specs a change touches. The model can still run them while it
  works, as before.
* A project whose end-to-end suite cannot run in the worktree (a browser that is not installed, a server it needs) now fails a task that
  touches a spec, where before the pull request opened with the spec unrun. The output says why, and the fix step and the person both
  see it. This is deliberate: an unrun spec was the gap.
* A spec that already failed on the base and that the task only edited counts against the task. Measuring the touched specs on the base
  would need a second checkout of the base at verification time. Not done here.
* The specs run in every verification round, so a task that touches many spends that time each round. The cap of 40 bounds it.
* `--` is passed for every package manager, as the model is told to. A manager or runner that reads a literal `--` differently would
  see the specs after it. They are still plain positional arguments, and none of them starts with `-`.
* The pull request's specs section comes right after **Checks the app ran** (ADR-0153). That one reads the `baseline` measurement, and
  this one reads the `changed-specs` step.
* The project checks run in every round, also in the last round that ADR-0155 shortens. The changed specs count with them, so they run
  in every round too.

## Alternatives considered

* **A shell pipeline in the command text** (`git diff … | grep … | xargs npm run test:e2e --`). Rejected: the safety of every path would
  live in shell code, and `xargs` and the filters behave differently from one machine to another.
* **Template the paths into `command`.** Rejected: it breaks the rule that command text is never rendered (ADR-0010).
* **A new verification category.** Rejected: every factory without the step would fail with "this factory has no check for …".
* **A new step kind.** Rejected: a command with an argument vector is what this is, and a command step already has the approval, the
  trust and the output handling.
* **Run the whole end-to-end suite.** Rejected: too slow to run in every round, and it mostly tests what the task did not touch.
