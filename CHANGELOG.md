# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses semantic versioning once released.

## [Unreleased]

## [0.41.0] - 2026-12-23

### Changed
- The UI kit is `aifactory-ui` 0.8.0: smoother transitions in buttons, charts, menus and notifications.

## [0.40.0] - 2026-12-22

### Changed
- The last verification round does not ask the task coverage again about files it has just passed on. ADR-0176.
- Autopilot: when everything had passed and a last review then disagrees, the task opens a pull request that says what is open and waits for a person, instead of ending blocked. The app never merges it. ADR-0176.
- Reviewers' notes that are not findings are listed in the pull request under "Known issues". ADR-0176.

## [0.39.0] - 2026-12-22

### Changed
- When the last, confirming round of a verification finds something and no round is left, one more round fixes it and one confirms the fix, once per run. ADR-0175.
- The task coverage and public contract reviews report a replaced or removed behaviour, or an unrecorded contract change, as a finding as soon as they see it, not as a note. ADR-0175.

### Fixed
- Autopilot: a run that just ended is no longer reported as ended "while the app was not watching it"; a recovered run keeps its own error.

## [0.38.0] - 2026-12-22

### Changed
- The last verification round, which only confirms, does not run the project's checks and the end-to-end specs again when no file changed since they passed. ADR-0172.
- Autopilot: runs leave out the advisor model of your own Claude CLI settings. Your settings and other runs are not changed. ADR-0173.
- Autopilot: a task's worktree starts from what was merged on the remote, fetched first. ADR-0174.
- Autopilot: a cause every task shares (provider, daily limit, project setup) makes the queue wait instead of blocking task after task. ADR-0174.

### Fixed
- Autopilot: a paused autopilot stays paused when the app is opened again.
- Autopilot: a "requires" line no longer makes dependencies of ordinary words, and a list under "Blocked by" is read.

## [0.37.0] - 2026-12-21

### Added
- Autopilot: without a judgment service, a task's size may come from a label (`autopilot:size-s`, `-m`, `-l`, `-xl`).
- Autopilot: a task that lists no acceptance criteria says so in its pull request.
- Autopilot: a project has four ways of working that are not measured yet, all off: reviewers with no skills, building at low effort, telling the builder which tests cover which files, and starting the next task while checks run. ADR-0171.
- Each model call keeps its time, its cache write lifetimes and what its first request read from the cache.

### Changed
- Autopilot: the reviewers of a verification round run side by side, after the task coverage, so a round takes about as long as its slowest reviewer. ADR-0170.

### Fixed
- Autopilot: a fix run reviews the code on the tier the task's size asks for.
- A run's cost view no longer counts a group's usage on top of its children's.

## [0.36.2] - 2026-12-21

### Fixed
- A command that is cancelled or times out now also stops what it started in a process group of its own (a test runner's servers). They used to keep their addresses, and the next run's tests could not start. Autopilot runs stop such leftovers after every command, and before a run starts. ADR-0169.
- A failed command in a verification round says which step failed and its last line of output, instead of "Project checks: the command exited with code 1".
- A verification loop stops at once when a check could not start because an address is taken, or when a command fails again after a fix that changed no file. The Autopilot does not ask the manager about those, and the task page says what to do.

## [0.36.1] - 2026-12-21

### Fixed
- Autopilot: the plan names at most three end-to-end specs, and the step that runs them stops after five minutes. A verification round used to run hundreds of tests, over and over, and spend tokens on fixes for their noise.

## [0.36.0] - 2026-12-21

### Added
- Autopilot: a task may be planned on the strong model and built on the middle one (`planThenBuild`, off by default). The plan lists the files, the decisions to confirm (shown in the pull request) and the pages to capture. ADR-0159, ADR-0168.
- Autopilot: tests an agent weakened (removed, skipped, loosened) are found by the app, not by a reviewer, and a changed layer with no test is a finding. ADR-0160, ADR-0163.
- Autopilot: a review answers each criterion of the task, and the model may add the cheap review categories. ADR-0161, ADR-0162.
- Autopilot: checks run what the integration branch says, and the agent's edits to check scripts are put back. ADR-0164.
- Autopilot: a trial merge (`mergeTrial`, off by default) says what the merge gate would do without merging. ADR-0165.
- Autopilot: a run does not start beside work that already exists for the task, and a step has a turn limit. ADR-0166.
- Autopilot: a change to the UI with no spec may run the whole end-to-end script (`e2eWholeSuite`, off by default), and the plan's pages are captured as pictures that lose their metadata. ADR-0167, ADR-0168.

## [0.35.0] - 2026-12-18

### Added
- Autopilot: the agent may run any command the task needs (a tool of the domain, a script that reproduces a failure, a package it installs) inside the Claude CLI's own sandbox. Writes go only to the worktree and a scratch folder next to it, which is emptied before the first step and deleted when the run ends. Reads outside the project are blocked except the tool installs, browser caches and the repository's `.git`. `.env`, home-folder tokens and token variables are hidden, and the network reaches only the package registries. A command never retries outside the sandbox. Nothing to set: where no sandbox can start (Linux without a working `bwrap`), the project's checks run as before. ADR-0158.

## [0.34.0] - 2026-12-18

### Added
- Autopilot: after a worktree's install, the app installs the browsers the project's tests need (Playwright, Cypress) with a fixed installer run from the binary the install just made. Never `--with-deps`, never a project script, and a failure ends the run before the first step, so no tokens are spent on a machine problem. ADR-0157.

## [0.33.0] - 2026-12-17

### Added
- Autopilot: the verification runs the end-to-end specs a change adds or changes, from the app itself, as separate arguments to the project's end-to-end script. Reviewers, the fix step and the pull request see a result the app measured, not the author's word. A change that touches no spec skips the step. ADR-0156.
- Autopilot: the pull request lists the checks the app ran on the final change (typecheck, tests, build, lint, format), and says when a failure was already there on the base. ADR-0153.

### Changed
- Autopilot: what a test run wrote is taken out before each review: report folders, and new screenshot or snapshot baselines whose test is not part of the change. The model is told to run only the test files its change touches. ADR-0152.
- Autopilot: the pull request's description comes from the step that wrote the change, without proposed files or the app's own blocks, instead of from the last reviewer. The commit message adds the description's first paragraph, without trailer lines. ADR-0153.
- Autopilot: a task keeps what a person sees (where a link leads, what a page shows) unless it asks to change it in plain words, and the task coverage fails a change nobody asked for. ADR-0154.
- The last verification round reruns only the reviews whose concern the fixes touched since they passed, and the task coverage always. ADR-0155.

## [0.32.0] - 2026-12-17

### Changed
- Autopilot: the project's test scripts are found by what they are, not by one spelling. `test:e2e:mobile`, `test:e2e:desktop` and a script that runs `playwright test` or `vitest run` under any name are allowed to a task; one that writes snapshots, opens a window or a report, installs or never ends is not. The check of a script's name now matches whole words (`ui` no longer catches `build`, `dev` no longer catches `device`). ADR-0151.
- Autopilot: the model is told which commands it may run, in every step that writes or fixes code, and a refused command now answers with the allowed list. Before, a task asked for `npx playwright test` and `npm run build:web`, was refused, and never tried the `npm run test:e2e` that was allowed.

### Added
- Autopilot: a project can block or add test scripts by name (Setup, Environment). Both lists are empty by default, so a saved project changes only through its scripts' own names.

## [0.31.0] - 2026-12-17

### Added
- Autopilot: a check that already fails on the integration branch is no longer the task's. The project checks run apart, the base is measured before the task changes anything, and a formatter or linter that already failed only counts for files the task made worse. A test, typecheck or build that fails on the base gets a task of the app's own (no tracker) that runs first; the task that waits goes back to work by itself, at most three times, or starts again with the check taken as known when that task is stuck or a person presses "Go on, the base is known to fail". A check that fails once and passes when run again is retried once. The pull request lists what was already failing. ADR-0150.

### Changed
- Autopilot: a task may run the project's own `test:*` and `e2e*` scripts while it works; only a task that puts the base right may run the formatter's write script.

## [0.30.0] - 2026-12-17

### Added
- Workflows can be saved as a folder with each prompt as a Markdown file. ADR-0143.
- Route steps choose the next step, forward or back a limited number of times. ADR-0144.
- Gates open on a condition and may ask a person to choose between named answers; only model steps offer choices. ADR-0145.
- Named roles that model steps take, set once per workflow. ADR-0146.
- A share of finished runs is graded against a rubric, on the cheap tier and within the daily limits. ADR-0147.
- Runs record their commit and can be compared with another preset. ADR-0148.
- A workflow is offered its template's newer version and takes it on a press; trust is switched off when the new steps run command text it did not have. ADR-0149.

### Changed
- Autopilot: only XL tasks are sliced, the plan has to meet the task, and `format:check` runs with the project's checks. ADR-0141, ADR-0142.
- The UI kit is taken from npm as `aifactory-ui` 0.7.2.

### Fixed
- The Sonar inline-style exception covers the Autopilot window's CSP. ADR-0086.

## [0.29.0] - 2026-12-17

### Changed
- Autopilot: the agent edits the task's worktree in place instead of writing every changed file whole in its answer, and the steps that edit get the project tree and instruction files instead of the whole pasted project. Both factories run the project's own checks without asking; any other command, the network and any file outside the worktree are refused. Read-only Claude CLI steps run in `dontAsk`, unattended ones ignore the worktree's own Claude settings, and new links or files over 2 MB are put back before review. ADR-0140.

## [0.28.0] - 2026-12-16

### Added
- Autopilot: a task is checked against what it depends on before it starts. A `Depende de` / `Depends on` link, an issue key, or a relation the tracker records (Linear "blocks", a Notion relation property) is looked up in the task's own source: a dependency that is ready runs first and the task waits, any other state goes ahead with a note, and one that is missing, blocked or circular is asked about once. The pull request opens with "What this stood on". ADR-0139.

### Changed
- Autopilot: the slice plan reads the readers' map and plans three slices for an L task and no slice that only documents or tests; the task coverage review checks where the change was made; the code review runs on the middle tier except for an XL task.

## [0.27.0] - 2026-12-16

### Added
- Autopilot: a task whose code is on a branch that has not landed yet starts again from that branch, once, without asking anyone. The implement step can report that the code it needs is on another branch; the app checks the claim with git on this computer (the branch exists, is not the integration branch, is not merged yet and holds files missing here) and the branch guard, then queues the task again from a new worktree cut from it. A claim that does not hold blocks the task with fixed words. The pull request targets that branch and moves onto the integration branch once the branch below has landed; merging stays integration-only. ADR-0138.

### Changed
- Autopilot: the first round of a verified loop no longer pays a model to say "Nothing to fix yet": its fix step is skipped while no check has run, unless an earlier answer left a file unwritten.
- A run notice counts new tokens, not what was read again from the prompt cache. Before, a long agent step looked many times bigger than it was.

## [0.26.0] - 2026-12-16

### Added
- A local code quality server, set up from the app. *Settings → Integrations → Code quality* (and the same card in Autopilot) starts a SonarQube Community container on this computer with one press: the ~1 GB image is downloaded only after the window says so, and the administrator password and the token are generated and kept in the secret store, never shown. Nothing starts until a press, unattended runs never start it, and the container uses only its own name, volumes and port (127.0.0.1:9002). ADR-0137.
- A *Code quality* step: it scans the project folder with that server and keeps the gate and the findings (file, line, rule), asks first unless the factory is trusted, and ends a loop with `QUALITY_CLEAN` once the code is clean. A committed factory, `sonarqube-local-loop`, scans, fixes and re-checks.
- `tools/quality`: SonarJS rules and a duplicate check on the files a change touches (`npm run quality:changed`), a local scan script (`npm run sonar:scan`) and coverage (`npm run test:coverage`).

### Changed
- Titles, slugs and paths are trimmed with linear helpers instead of backtracking patterns. Both apps start Electron through one shared `Shell.start`.

## [0.25.0] - 2026-12-15

### Changed
- Each model step can ask the Claude CLI for an effort (`--effort`, for that call only). Before, every call took the person's own default, so classifying a task and checklist reviews thought as hard as building. Autopilot gives each role one: low to read, classify and run checklist reviews, medium to build, cut into slices and fix, high for security and architecture reviews. An `--effort` in the provider's own arguments still wins. The task page shows the effort next to the model. ADR-0135.
- Autopilot: the box to write to a task is a panel beside the canvas, opened from *Write to task* in the task's header, instead of a card above the canvas. The header goes to two lines on a narrow window instead of squeezing the title.

### Added
- Autopilot: *Run the app* on a task's page starts the project's dev server in the task's worktree, to see what the task has done so far, then *Open the app* and *Stop the app*. The command and address are set in the project setup (Environment), with what the project's files suggest one press away. The command runs as a program with arguments, the address is on this computer only, one task's app runs per project, and it is stopped before the worktree is removed. Runs never use it. ADR-0134.

## [0.24.0] - 2026-12-15

### Changed
- Autopilot: the engine keeps the ledger of a large task's slices. Each pass builds one slice, read from the plan, and gets the titles of the others and short notes from the last pass instead of that pass's whole answer with every file it proposed. A slice is done when the project checks pass after it; one that still fails after a retry is marked and the loop moves on, so a project that was already failing never holds the task. Each slice starts its own conversation with the Claude CLI. ADR-0133.
- The Claude CLI's conversations are handed to a fresh one at 40% of the window the CLI compacts at for that model (160k for current models, as before; 80k for models compacted at 200k). The app sets no compaction window of its own: the CLI's own setting applies, as in Claude Code. ADR-0133.

### Added
- The run view lists a slice loop's slices with what became of each, the edition's task page shows one card per slice, and a step's context is shown against what the CLI fills before it compacts. A step says when the CLI compacted its conversation.

## [0.23.0] - 2026-12-15

### Changed
- The Claude CLI keeps one conversation per phase instead of starting from nothing at every step (`--session-id`, then `--resume`): the passes of a loop build on what the agent already read, review and test steps still start fresh, parallel steps never share, and a conversation past 160k tokens is handed to a fresh one. A new sessions mode, "Shared within each top-level step" (`by-phase`), which Autopilot task and fix factories use. A resumed call reports only the cost it added. ADR-0132.
- Autopilot: when the readers mapped the project, the steps after them get that map instead of the pasted project files; the agent opens what it needs.
- Autopilot: the task coverage review fails a task only on the core of what it asks, not on optional parts or ones it has no tool to check. ADR-0131.
- The Claude CLI no longer starts the MCP servers of the user's settings, connectors or project (`--strict-mcp-config`), only the app's own approval bridge. On a trivial call this cut what is written to the cache from about 23,000 to 6,400 tokens. ADR-0130.

### Added
- `scripts/run-cost.mjs` shows where a run's tokens went, step by step, in weighted units, and leaves out the steps a resumed run copied from an earlier attempt.

## [0.22.0] - 2026-12-14

### Changed
- Both apps use dark-ui-kit 0.7.0: cards and insets are drawn with a hairline instead of a border, dialogs, menus, tooltips and the toast stack follow the kit's new look and motion, and the kit's new fills and keyframes are mapped to the app's own colours.
- The Home composer's text field keeps its visible hint as its accessible name.
- Autopilot: the window's content security policy allows inline styles, as the assisted app's already did, because the kit's components carry their own keyframes. Scripts stay limited to the app's own files. ADR-0086 notes it.

## [0.21.0] - 2026-12-14

### Added
- Autopilot: a task says how many tokens and minutes it has used, every so many of each (heads-up only: no run is stopped or failed for tokens or time, and no default wall-clock limit applies). The thresholds, an off switch and a per-task mute are in the setup and on the task page.
- Autopilot: write to a task while it works (the next step reads it once, as a note from you) or resume a stopped one with a message.
- Autopilot: the task page shows why a stopped task is where it is, round by round (what failed, tokens, time), and the size the work is planned for, which can be set.
- Autopilot: a setting to let the model choose extra review categories (off by default: the checks come from the project, the task coverage, the code review, and what the task's words and files call for).
- Runs keep how many turns a CLI agent took inside one call.

### Changed
- Autopilot: the step that fixes what a round found runs on the middle tier. A size that could not be judged is said in the scheduler's notes.
- ADR-0129 records these decisions.

## [0.20.0] - 2026-12-14

### Added
- Autopilot: a task that asks only for a concept or a design ("apenas conceptual", "design only", "no implementation"…) is blocked with a question before any run starts, and a Resume answers it. The label `autopilot:scope-confirmed` skips the question.
- Verification: a loop stops after four rounds in which something failed and the fix steps only wrote documentation, even when the failing checks keep changing.
- Failures: a plain-words reason for a verification failure (what was written, which checks failed, whether the same one failed every round), shown in the failures panel and, in Autopilot, in the task's reason after "Why:".
- Autopilot: resuming a task whose earlier runs failed the same verification failure again and again says which attempt it is, on the task and in the tracker comment. It only warns.

### Changed
- ADR-0128 records these decisions.

## [0.19.1] - 2026-12-14

### Fixed
- Autopilot: the `.env` copied into a task's worktree is ignored by git in a real linked worktree, so `git add -A` can no longer stage it.
- Autopilot: the production-branch guard ignores case and the `refs/heads/` and `origin/` spellings, and the setup form, the integration-branch button and the pull-request proposal all use it.
- Autopilot: the secret scan finds Stripe live keys, webhook secrets, AWS secrets, connection-URL passwords, JWTs and unquoted `.env` values, a word like `latest` no longer hides a key, a path git quoted is shown readably, and a diff it could not read in full is a warning, not a clean answer.
- Autopilot: payments, deposits, signatures, identity and storage buckets raise the risk band and the checks chosen for a task.
- Autopilot: a tracker title is cleaned and cut at intake, so one odd task no longer stops the others; an at sign in a title cannot notify anyone from the pull request.
- Autopilot: a task estimated larger than a whole allowance window is blocked with a request to split it instead of waiting for ever, and the cost estimate has a floor.
- Autopilot: the merge gate needs a real 40-character commit id and reads path rules without regard to case; a live key is recognised anywhere in an environment value.
- Autopilot: the task context reads the source before the decision records, with a larger budget; `composer.json` scripts are detected and a monorepo says where its project files are.
- Autopilot: stopping a task leaves a comment on the tracker, the evaluation says how many tasks wait for a slot and when the allowance window is unknown, and the loop no longer says the code review failed when it never ran.

## [0.19.0] - 2026-12-14

### Added
- A failure ledger and a manager: failed steps are kept in a machine-local ledger (`failures.json`, never exported) and a manager reads a failure, names the cause and proposes one fix, which is always a person's press and runs once per failure ([ADR-0118](docs/adr/0118-failures-are-kept-in-a-ledger-not-in-memory.md), [ADR-0119](docs/adr/0119-a-manager-finds-the-cause-and-fixes-once.md)). In Autopilot the manager can retry a failed task once, behind a project switch that is off by default ([ADR-0120](docs/adr/0120-the-edition-manager-retries-a-failed-task-once.md)), and the Work screen shows failures that repeat ([ADR-0124](docs/adr/0124-the-edition-shows-failures-that-repeat.md)).
- A wall-clock limit for each kind of model step, so a step that never answers ends instead of waiting forever ([ADR-0125](docs/adr/0125-a-wall-clock-limit-for-each-kind-of-model-step.md)).
- A small evaluation harness for the verification loop (`eval/`, `scripts/eval-compare.mjs`) to compare changes to it ([ADR-0127](docs/adr/0127-a-small-evaluation-harness-for-the-verification-loop.md)).

### Changed
- Autopilot: reviewers read the files themselves and never judge a cut copy, verification remembers the checks that passed and stops when a round makes no progress, and large tasks are built in slices ([ADR-0115](docs/adr/0115-reviewers-read-the-files-and-never-judge-a-cut-copy.md), [ADR-0116](docs/adr/0116-verification-remembers-passes-and-stops-without-progress.md), [ADR-0117](docs/adr/0117-large-autopilot-tasks-are-built-in-slices.md)).
- Files are read on every pass, a round fails when a check cannot run, and a server the run did not start is refused ([ADR-0121](docs/adr/0121-files-per-pass-failed-checks-and-ports-in-the-shared-engine.md)).
- Autopilot: files an agent may not change are put back before a reviewer reads ([ADR-0126](docs/adr/0126-files-an-agent-may-not-change-are-put-back-before-review.md)).

### Fixed
- Autopilot: every task has a way out of a wait that never ends ([ADR-0119](docs/adr/0119-autopilot-tasks-always-have-a-way-out.md)), and the task page keeps asking for the run until it has ended.
- A reviewer that gave no usable answer stops the loop instead of sending a fix, and the ledger tells it apart from code that failed review ([ADR-0122](docs/adr/0122-a-reviewer-that-gave-no-answer-is-not-a-finding.md)).
- The text of a ticket is closed between marker lines the ticket cannot imitate ([ADR-0123](docs/adr/0123-the-text-of-a-ticket-is-closed-between-marker-lines.md)).

## [0.18.1] - 2026-12-13

### Fixed
- A file the model proposes inside a fenced block that holds fenced blocks of its own is no longer cut at the first inner fence. This made the Autopilot's verification loop rewrite a truncated design document every other round and never converge. One reader (`shared/fences.ts`) now serves artifacts, questions, follow-ups, verification blocks and the planner; a block the model never closed is read as before ([ADR-0114](docs/adr/0114-reading-fenced-blocks-in-model-output.md)).

### Changed
- A proposed file whose block the answer left open (a reply cut short) is shown as Incomplete and is never applied, in the Autopilot or by hand. The Autopilot records an `artifact.refused` event and the next fix step is told which file was not applied. The file proposal rule now asks for a longer fence when the file contains code blocks.

## [0.18.0] - 2026-12-13

### Added
- Autopilot: a project can merge **without an approval** (Branches and merge, "Merge on its own (solo)"). GitHub does not let the author of a pull request approve it, so a solo project could never merge. Off by default; only the approval is dropped: green checks, resolved threads, no pending comment and the integration-branch-only rule all still hold, and the record of the checks on the latest commit becomes required ([ADR-0112](docs/adr/0112-solo-projects-merge-without-an-approval.md)).
- Resume goes on where the run stopped: a verification loop that used its rounds copies the rounds that finished and continues at the next one (or inside the one that stopped half way) with its full number of rounds again, and it can be resumed as often as you like. A parallel group runs only the children that did not finish. The resumed run keeps the checks the classifier chose, and the Resume button says where it continues ("Continue from Verify, round 5"). In Autopilot, a blocked task without a pull request continues its own run in the same worktree instead of starting again from the queue ([ADR-0113](docs/adr/0113-resume-continues-inside-loops-and-groups.md)).

### Changed
- Autopilot: a project's setup is five tabs (Tasks, Task states, Branches and merge, Limits, Environment) instead of one long column. Fields sit side by side with a plain-words hint and an example, the tabs show how many things are missing, and the list of what is left stays beside them.
- Autopilot: a task's run details are the kit's own Trace, Tokens & cost and Events views. The tokens and cost of every card add up to what the run spent, events list starts, ends, new rounds, skips and failures, the clock of a run that ended stops at its end, and the panel can be collapsed again. The Agent lanes and Critical path tabs are gone.

### Fixed
- `{{diff}}` includes the files a run created (new files that are not git-ignored; credential files and what the factory's context ignores stay out). A change made only of new files, such as a design document, no longer looks empty to the task coverage and fails every round.
- Autopilot setup: the hint for the task states said any of them could be left empty, but "work started" is required; and clearing "Fix attempts" silently set it to 1 instead of keeping the value.

## [0.17.0] - 2026-12-12

### Added
- Forgeloop and Forgeloop Autopilot open each other: a round button at the top of the sidebar (also Ctrl/⌘+Shift+O, and in Forgeloop's command palette) with the other app's mark. It widens on hover, runs a ring round itself while the other app starts, and when the other app is not installed explains that it is a separate download and offers its page. Each app finds the other without a shell ([ADR-0111](docs/adr/0111-the-two-apps-open-each-other.md)).
- Autopilot has its own icon and mark (teal, with a heading needle) so it tells apart from Forgeloop in the dock, in the sidebar and in the switch.

## [0.16.1] - 2026-12-12

### Added
- Autopilot: the GitHub dialog can sign in with the `gh` command's login instead of a pasted token (it was already supported by the engine, the screen had no way to choose it).

### Changed
- Autopilot: the GitHub dialog follows the order you do things in (sign in with, token, test), shows the result and any warnings inside the dialog, links to GitHub's token page with the permissions Autopilot needs, and shows *NO LOGIN* instead of *NO KEY* when the `gh` login is missing.

## [0.16.0] - 2026-12-12

### Added
- Autopilot: the Work screen is the kit's Kanban board, one per project, with the kit's Agent Inbox beside it (Needs you, Working, Done): cards expand to show what happened, a blocked task offers Resume or Open task, and queued tasks are listed under it.
- Autopilot: **Usage** on the kit's charts: what was spent today and over the last 7 days, tokens, and how much went to fixing
  checks (cards with sparklines); spend per day over 7, 14 or 30 days against the period before; where it went per project over
  the last week; and the costliest tasks, each opening its page. The history is computed from the local run summaries, with no
  network (`work.usage`).
- Autopilot: switch between the tasks of a project from the task's page: a search by id or title grouped by state, previous and
  next buttons, and Alt+↑ / Alt+↓. The canvas starts afresh for each task.
- Autopilot: a command menu, cost figures on Usage and the task page, and a resizable trace panel on the task page.
- Development: `npm run dev:mock` and `npm run dev:autopilot:mock` run the real Electron shell on the in-memory mock API.

### Changed
- Both apps use dark-ui-kit 0.6.1 (agent crew detail panel, interactive model wheel, reworked critical path).
- Autopilot no longer offers ACP agents in the providers panel.

### Fixed
- Autopilot: provider, dialog and integration styles that had been dropped from the edition's stylesheet are back; Work cards open their task when toggled.

## [0.15.0] - 2026-12-12

### Added
- **Forgeloop Autopilot, a second app in this repository** ([ADR-0093](docs/adr/0093-a-second-edition-in-the-same-repository.md) to
  [ADR-0101](docs/adr/0101-skills-in-the-autonomous-edition.md)). It takes the tasks assigned to you in a ready state from Linear or
  Notion, works each in its own worktree cut from an integration branch, opens the pull request, follows the checks and fixes them,
  and merges on the integration branch only with a human approval, resolved threads and no open topic. It never touches a
  production branch. Own app id, data folder and update feed (`autopilot-v*` tags); Forgeloop's rules are unchanged.
- Autopilot puts the screenshots its UI checks take into the pull request's description, from a pictures-only branch that is never
  merged; fixes of failing checks run a dedicated fix factory in the task's worktree; a project needs "Follow and fix the checks"
  before it can be switched on, and a task whose fix cannot start three times is blocked with the reason.

### Fixed
- Autopilot: with an API model, the files a step proposed were never written into the worktree, so the checks ran on unchanged code;
  the pull request gate had no checks to run, so it never opened on its own; an environment or install failure left its worktree
  and branch behind; the release job failed to upload to the update feed when a platform's installers were missing.
- A worktree whose base branch exists only on `origin` (a fresh clone with `develop` never checked out) failed with newer git;
  it now starts from `origin`'s copy, and the new branch never tracks its base.

### Changed
- Autopilot: the window uses the kit's application frame, and a task opens on its own full page: the task, its five stages (plan,
  implement, verify, pull request, merge) and what each is made of on the kit's orchestration canvas, every step drawn from the
  start and queued until it runs, with a ticking clock and the trace under it. The flow in Projects shows all eight steps, and the
  preview's setup checklist has the app's nine items.
- Autopilot: the window's content security policy no longer allows inline styles (`style-src 'self'`); only the dev server
  relaxes it, to inject its CSS.
- **Notice boxes, open/close regions, search boxes, the run's stage strip and step timeline, diffs, limit bars, help "i"s, the
  copy button, suggestion fields and key fields are new items in the component kit** ([ADR-0090](docs/adr/0090-new-kit-items-and-compact-density.md)),
  and the hand-drawn versions are gone. The whole app is one density step tighter: smaller text, 28 px controls and less
  padding, so a run shows more at once. A step in a run's timeline now builds its output when you first open it.
- **The interface is built on a shared component kit** ([ADR-0086](docs/adr/0086-renderer-ui-kit.md)). Buttons, icon
  buttons, badges, key caps, spinners, switches, segmented controls, tabs, tooltips and menus are the kit's, in
  Forgeloop's own colours. Corners, control heights and shadows follow the kit, and icons are drawn by one icon set.
  Menus open where they fit, move with the arrow keys and jump to a letter you type; tooltips open together as you move
  along a toolbar.
- Interface scale now also scales the kit's components.
- **Usage, the run's tool calls, plan and timeline, the audit trail, Memory and the sidebar navigation use the kit's own
  charts and lists** ([ADR-0089](docs/adr/0089-kit-charts-and-agent-items.md)). Usage has stat cards, a line per factory per
  day and daily-limit meters; a run's timeline shows its steps nested; the drafted factory on Home is a plan you can rename and
  reorder before creating it. The Work board is an agent inbox by run state, the history list is a data table you tick runs
  in, and the setup checklist is a guide with sections. The approval before a step runs is the kit's approval card, Needs you is its decision list, a request to run a command is its permission prompt, the model's questions are its decision card, and the schedule's time is
  its time picker. Stopping a run or denying a request no longer takes a reason. Memory no longer edits a note's title, pins it or pauses it.
- **The factory, work and list pages are rebuilt from the kit's pieces** ([ADR-0088](docs/adr/0088-pages-composed-from-kit-primitives.md)).
  The factory page has a breadcrumb, cards with headers for the task, model, skills and schedule, a flow whose steps are
  real buttons over one drawing, and step cards on the kit's card. The work board and its needs-you rows, and the lists of
  factories, projects and templates, are kit cards with a header, figures and a footer.

### Added
- **A home page that drafts a factory from a conversation** ([ADR-0087](docs/adr/0087-home-a-conversation-that-drafts-a-factory.md)).
  Describe the work, reply to change the draft, and create the factory when it looks right. Nothing is saved until you
  create it. It replaces the one-shot composer (ADR-0082); what needs you, recent runs and recent factories stay below
  it, and *Draft a factory* on a follow-up still fills it in.
- Finished code in TypeScript, JavaScript, JSON and shell blocks is highlighted.
- A right-click menu also opens from the keyboard (Shift+F10).

### Removed
- **The light theme.** Forgeloop is dark only: the Light and Follow system choices and the *Toggle Theme* command are
  gone, and a saved choice is read as dark.

## [0.14.0] - 2026-12-10

### Changed
- **Updates install on macOS without signing.** An unsigned Mac build now downloads and installs the update itself on
  *Restart to update*, instead of sending you to the release page
  ([ADR-0081](docs/adr/0081-unsigned-macos-builds-replace-their-own-bundle.md)). If it cannot write the folder the app is
  in, or it runs from the disk image, it still links to the release page.

## [0.13.1] - 2026-12-10

### Fixed
- On macOS, an update that cannot be installed in place (the app is not signed) now links to the release page instead of
  offering a *Restart to update* button that did nothing.

### Changed
- The build and release workflows run their actions on Node 24.

## [0.13.0] - 2026-12-10

### Added
- **Templates page with tabs.** Templates are grouped in tabs with compact cards, and a drawer previews a template's steps
  before you use it.
- The first time you run a factory with no skills chosen, Forgeloop asks whether to use skills; answering "without" is
  remembered.
- The runs board shows only the live runs of the project you chose.

### Changed
- **One order for actions.** Buttons, title bars and menus put destructive actions on the far left, the main action on the
  far right, and Delete… last in a menu ([ADR-0079](docs/adr/0079-order-of-actions.md)).
- **Memory is for what your project's docs don't say.** Set up with AI and the built-in templates no longer save a step's
  whole output as a note, the Memory page groups notes by who reads them and flags long ones
  ([ADR-0080](docs/adr/0080-memory-is-for-what-the-project-docs-do-not-say.md)).
- Hovering the notifications pauses their timers without opening the pile; focus or F8 still opens it.

### Fixed
- **Run app** says when a project's packages are not installed instead of starting a dev server that fails.
- A failed update install now shows an error you can retry instead of doing nothing, and the updater's warnings and errors
  are kept in `updates.log` in the app's logs folder.

## [0.12.1] - 2026-12-09

### Changed
- Toasts no longer have a coloured left edge; the colour stays on the icon.

### Fixed
- Running the app from the desktop no longer fails with `spawn npm ENOENT` when Node comes from nvm, Volta, fnm, asdf, mise
  or pnpm: those folders are now part of the program search path.

## [0.12.0] - 2026-12-09

### Added
- **Edit one step with AI.** Add or change a single step from a description without redrafting the whole flow
  ([ADR-0078](docs/adr/0078-editing-steps-with-ai.md)).
- **Skill scan.** Skill text is checked offline for risky lines before you trust it; the result is a hint and never changes
  trust ([ADR-0075](docs/adr/0075-scanning-skill-content.md)).
- **Optional Deep scan** with a skill scanner you installed yourself. Off by default, runs only when you press the button
  ([ADR-0077](docs/adr/0077-optional-external-skill-scanner.md)).
- **Skill packs.** Review a pack, trust several skills by hash at once, and an import keeps going if you leave the screen
  ([ADR-0073](docs/adr/0073-trusting-skill-packs.md)).

### Changed
- Toasts pile up behind the newest one, and repeated skill-trust toasts merge into one.
- A provider's time limit now counts silence, not total time, so a long answer that keeps streaming is no longer cut off
  ([ADR-0076](docs/adr/0076-provider-time-limit-is-a-limit-on-silence.md)).

### Fixed
- Resuming a run continues from the questions you already answered and uses the model currently chosen
  ([ADR-0074](docs/adr/0074-resume-continues-from-answers-and-current-models.md)).

## [0.11.0] - 2026-12-09

### Added
- **For each item.** A step can fan out over a list the model produced, one copy per item (`{{each}}`). Off by default; at most
  50 items and 8 copies, asked through the autonomy policy and checked against the run budget before each copy
  ([ADR-0072](docs/adr/0072-for-each-item-steps.md)).
- **One list of what needs you, a Usage page and factory version history**, with run comparison, saved History views, a context
  map, a timing waterfall, per-step ratings and suggestion-only prompt help
  ([ADR-0071](docs/adr/0071-needs-you-usage-history-and-refine.md)).
- **Provider allowance windows** are read and shown in the sidebar
  ([ADR-0069](docs/adr/0069-reading-provider-allowance-windows.md)).
- **Run the app** on web, Android and iOS from a step or a button.
- **Optional TypeSafe judgments** for conditions, the planner and failing checks
  ([ADR-0066](docs/adr/0066-typesafe-judged-conditions.md),
  [ADR-0067](docs/adr/0067-typesafe-in-the-planner.md),
  [ADR-0068](docs/adr/0068-typesafe-reads-failing-checks.md)).
- Recommended models are spread across providers, skills can be saved one at a time or all at once from an import list, and
  *Start over* erases the data folder and restarts.

### Changed
- **Runs spend fewer tokens** ([ADR-0070](docs/adr/0070-spending-fewer-tokens-per-run.md)): the Anthropic API is asked to cache
  the stable start of a prompt, a shared agent session is not sent the same instructions twice, long command output is shown
  to models in a failure-focused form, the refine pass is skipped after an approved review, and TypeSafe is asked once per run
  about the same text. Cached input tokens are now counted.
- Many pages show the error with a retry instead of loading forever or claiming there is nothing; busy buttons ignore repeat
  clicks; toasts pause while read.

### Fixed
- A reply cut off at the output limit now fails the step instead of passing as finished.
- Shared ACP session cost is counted correctly.
- The app icon shows in the Linux dock; the factory card footer no longer overlaps the status.
- A workflow file committed to a project (`.factory/flows/*.flow.json`) no longer carries the project id, the archive time,
  the worktree folder or the opt-in to your own skills. They belong to this machine, and an export already left them out.

## [0.10.0] - 2026-12-07

### Added
- **Questions with suggested answers.** A model step can now ask you instead of guessing. The questions appear one at a time,
  each with suggested answers (the model's pick is marked) and **Other** for your own words; the next question follows as soon
  as you choose, and after the last one the answers go straight back to the model, which asks more or settles. Interview
  (grill) templates use it, so they work like a real interview. Any model step gets a **Questions** row: never ask, or may ask
  me, and for a scheduled or CI run with nobody there, use its suggestions (the default, recorded in the history) or wait for
  you. Plan steps proposed by the AI come with it switched on. Your answers are written by the app from the stored questions,
  and the autonomy policy never answers for you
  ([ADR-0061](docs/adr/0061-questions-with-suggested-answers.md)).
- **Model presets and levels.** A preset (Economy, Balanced, Quality, or one you save) sets each step's level and each
  provider has its own table of models per level. Presets can mix providers, the built-in presets have editable models, and
  you can rename the three built-in levels or add up to eight of your own. A narrower limit is never allowed above a wider
  one. Deleting a provider lists what uses it and clears only the defaults; places that still name it show it as deleted and
  an attended run does not start until you pick another provider
  ([ADR-0051](docs/adr/0051-model-presets-and-provider-tier-tables.md),
  [ADR-0058](docs/adr/0058-narrower-limits-never-above-wider-ones.md),
  [ADR-0059](docs/adr/0059-presets-carry-models.md),
  [ADR-0060](docs/adr/0060-model-levels-and-built-in-preset-models.md)).
- **Agents that speak the Agent Client Protocol.** Add any such agent as a provider. Permissions go through one autonomy
  policy (supervised stays the default and is machine-local, never exported); files and terminals an agent asks for go
  through the app, with credential files refused and writes staged for you to apply; steps can share one agent session; and
  the step shows the agent's tool calls, reasoning, live cost and context use. Agents also get Forgeloop's own tools
  (plans, questions, memory, skills), and Forgeloop itself can be used as an ACP agent from an editor (off by default)
  ([ADR-0052](docs/adr/0052-autonomy-policies.md),
  [ADR-0053](docs/adr/0053-acp-client-provider.md),
  [ADR-0054](docs/adr/0054-agent-files-and-terminals-through-the-app.md),
  [ADR-0055](docs/adr/0055-agent-sessions-across-steps.md),
  [ADR-0056](docs/adr/0056-forgeloop-tools-plans-and-questions-for-acp-agents.md),
  [ADR-0057](docs/adr/0057-forgeloop-as-an-acp-agent.md)).
- **Setting up a factory is a guided flow.** Every factory belongs to a project, chosen when it is created, and a setup wizard
  with recent project folders gets a first one going. The factory's setup sections are tabs you can follow in order or jump
  between, new factories start from defaults you can save from a factory or in Settings, steps can be dragged to reorder
  and added from the Flow view, and the project picker copes with many projects
  ([ADR-0046](docs/adr/0046-every-factory-belongs-to-a-project.md)).
- **Settings.** A providers overview with grouped cards, the models a provider offers detected from its own endpoint, and
  the result of the last connection test remembered per provider.

### Changed
- The model per step kind is gone: a preset's levels and each provider's table decide which model a step uses
  ([ADR-0051](docs/adr/0051-model-presets-and-provider-tier-tables.md)).
- Step kinds have their own colours, and sections open and close with an animation
  ([ADR-0050](docs/adr/0050-step-kind-colours-and-animated-open-close.md)).
- Data written by versions from before the rename to Forgeloop is no longer read: the old `AI Factory` data folder, the
  `ai-factory.*` settings keys, old export tags and factories that had no project
  ([ADR-0048](docs/adr/0048-no-compatibility-with-pre-release-data.md)).

### Fixed
- A wide code preview (for example a diff with a long line) no longer pushes its step past the edge of the window; it scrolls
  inside itself.
- The check that rejects a step condition with a nested repetition (which could run for a very long time) no longer backtracks
  on long input.

## [0.9.0] - 2026-12-04

### Added
- **Pick models by how hard a step is.** Each model step can have a tier (most capable, balanced, fast and cheap), and
  three rows in Settings → Models (or per factory) say which model each tier uses. Steps left on Auto use the tier their
  kind usually needs, so filling those three rows gives every step a sensible model. The Design tab shows and edits the
  tier next to the model each step will use ([ADR-0037](docs/adr/0037-step-difficulty-tiers-and-loop-escalation.md)).
- **The AI suggests tiers.** Break down a goal with AI now proposes a tier and a reason per step, and "Suggest tiers…"
  rates the steps you already have. Prompts are sent as written, never with project files or memory, and nothing
  changes until you pick which suggestions to keep. A step that follows a detailed plan is usually rated balanced.
- **Loops can escalate.** "Escalate later passes" switches a loop's later passes to the most capable tier, so you pay for
  the strong model only when the first passes did not settle it.

- **Forgeloop updates itself.** It looks for a new release at launch and once a day, downloads it in the background
  (checked against the release's sha512) and offers "Restart to update" in the sidebar and in Settings → About. The
  AppImage and macOS app also update when you next quit; the .deb asks for your password. It never restarts during a run,
  and the check can be switched off in Settings → About. Installs older than this version need one last manual update
  ([ADR-0038](docs/adr/0038-the-app-updates-itself-from-github-releases.md)).

### Changed
- The model per step kind moved into a collapsed Advanced section (open when you already use it); the model strategy
  choice "By step kind" is now called "Per step".

## [0.8.0] - 2026-12-04

### Added
- **A Device step for Android emulators and iOS simulators.** Add step → Device, choose Android or iOS, pick one of the
  emulators or simulators on this computer, and switch on what you want it to do: install an app, launch it, open a link or
  deep link, run the project's UI tests (Gradle connected tests or `xcodebuild test`) and take a screenshot (after a short,
  adjustable wait, so it shows the app rather than its splash screen). Every action
  is off until you switch it on, and a step with none just gets the device ready. No commands to write: each action is a
  fixed program with its values as separate arguments, and the approval lists them in plain words. The step asks first
  (unless the factory trusts commands), finds your app and project files before the device boots, and stops what it
  started. Screenshots are kept with the run and shown in the run view. Forgeloop lists the emulators and simulators you
  already have; it does not create them ([ADR-0036](docs/adr/0036-device-steps-for-emulators-and-simulators.md)).
- **Command steps get a device picker too.** The command step editor can now choose a browser, emulator or simulator to
  run on; no more hand-editing the flow file.

### Changed
- **A usability pass, from a review of every screen** ([docs/usability-review-2026-12.md](docs/usability-review-2026-12.md)).
  - *Getting started:* the API key is the first field on a provider, saving it tests it and makes the provider the default
    when there is none, the Providers list tells "installed" from "ready", every Setup row has a button, and the first-launch
    banner goes straight to the key. Wording about where keys are stored now follows the real storage (OS keychain, weak, or
    unavailable), and removing a key asks first.
  - *Building factories:* removing a step can be undone, changing a step's kind warns before it drops settings, the Add step
    menu is grouped and described, Steps come right after the factory details, approval gates are called "Check prompt
    first" and "Check output after", Include and Exclude accept comma-separated lists, an empty Include says what that
    means, there is one command-access control and choosing Everything asks first, and step counts include commands.
  - *Runs:* the approval panel shows the formatted output (with an Edit toggle) and plain buttons ("Stop run", "Try again
    with feedback"), a loop says whether its stop text appeared or it hit its limit, "Apply all" applies one version per
    file and an overwrite is asked as a destructive step, a succeeded run says nothing has been applied yet, Cancel asks
    once a run has cost something, and Re-run and Resume say when they use the version the run started with.
  - *Elsewhere:* the command palette finds every Settings section ("api key", "budget"…), cancelled runs sit with failed ones
    on the board, the audit trail uses plain event names, Memory and the Work inbox say when a factory would not read the
    note or item, and form hints are announced by screen readers.

### Fixed
- Ctrl/Cmd+Enter no longer starts a second paid run when a run is already running or waiting, or when the key is pressed on
  a button or inside an approval (where it approves).
- A failed run's unfinished code block no longer shows a typing caret.
- The device screenshot's "open at full size" did nothing; it now enlarges the image in place.
- Error toasts stay until dismissed, and "Run failed" names the factory and offers to open the run.

- Switching a command step to another kind no longer leaves its device target behind (the run would have failed with
  "has a device target, which only command steps can use").

## [0.7.0] - 2026-12-03

### Added
- **The Claude CLI can run commands, with an ask-first list.** Command access has three levels: edits only (still the
  default), allowed commands, and everything. Set a default on the provider (Settings → Providers) and override it per
  factory. Commands on the ask-first list (`git push`, `rm -rf`, `sudo`, `curl`, … editable) always pause the step for
  **Allow** or **Deny**, and a denial is passed back to the model without stopping the run. Scheduled and CI runs still only
  propose unless the factory opts in, and command access never travels in exports, flow files or imports
  ([ADR-0034](docs/adr/0034-cli-command-access.md)).
- **Importing skills from a link with several of them.** Paste a GitHub link to a repository or a folder: when it holds
  more than one skill, Settings → Skills lists them (pinned to the same commit) and you preview and save the one you
  want. Nothing is downloaded until you pick one.
- **Command steps can run against a browser, an Android emulator or an iOS simulator (early).** A command step may name
  a `target`: Chromium, Firefox or WebKit, headless or headed, an Android Virtual Device, or an iOS simulator (macOS).
  Forgeloop prepares it only after you approve the step. A browser target tells the command which browser it asked for
  (`FORGELOOP_BROWSER`, `FORGELOOP_HEADLESS`); a headed one opens on your screen, or on a virtual display with `xvfb-run`
  when there is none. An Android target boots the virtual device (headless by default) on a free port, waits until
  Android has finished booting and gives the command `ANDROID_SERIAL`. An iOS target boots the simulator through Xcode's
  `simctl` without opening the Simulator app, waits until it is ready and gives the command `SIMULATOR_UDID`. An emulator
  or simulator that was already running is used as it is; one is used by one step at a time, a loop reuses its device,
  and Forgeloop shuts down only what it started. There is no editor for targets yet: set one in a workflow file
  ([ADR-0035](docs/adr/0035-device-targets-for-command-steps.md)).

### Changed
- The website is rebuilt automatically after each release.

## [0.6.0] - 2026-12-03

### Added
- **A factory can open a pull request.** The new **Pull request** step commits what the run changed, pushes the branch and
  opens a draft pull request on GitHub. It always shows the repository, branch, files, title and description first and
  asks, even when the factory trusts commands; if a file changes after you approve, it stops and writes nothing. The title
  and description come from templates (the default description is the previous step's output) or from a model step, so a
  skill can bring its own template. It needs the GitHub integration and the *Pull requests: write* permission comments
  already use ([ADR-0033](docs/adr/0033-opening-a-pull-request-from-a-run.md)).
- **A run can work on its own branch or in its own git worktree.** *Context → Where a run works* makes a new branch, or a
  new worktree in a folder you choose, before the first step, so your own checkout is never touched. A re-run makes a new
  one; a resume reuses the old one. The worktree folder is not exported with the factory.
- **The files a factory never sends to the model are now visible and editable.** Settings → Context holds the app-wide
  ignore list (add, remove, reset to the built-in one), and each factory's Context tab shows it as chips you can switch
  off for that factory ([ADR-0030](docs/adr/0030-context-ignore-defaults.md)). Entries accept `*`, `**`, `?`, a trailing
  `/` for folders and a leading `!` for an exception.
- **Project files can be refreshed and searched.** The Context tab has a search box that finds files and folders by name,
  path or glob (`*.ts`) across the whole folder, not just the first four levels, with the same include checkboxes; a glob
  can be added as an include pattern. A refresh button re-reads the tree, the inspector and git status, and they also refresh
  when you come back to the window. Files and folders the context ignores can be shown greyed with the rule that ignores
  them and a **Stop ignoring** action.
- **Pull a branch from the Git panel.** **Pull…** on the Context tab lists the remote branches (from local refs), can refresh
  them from the remote on request, and fast-forwards the current branch to the one you pick, such as `origin/develop`. It
  never merges, rebases or discards anything: it refuses a detached HEAD, tracked local changes and a folder a run is using,
  and stops with nothing changed when the branches have diverged. Only https and ssh remotes are used, no git hook runs,
  and nothing happens unless you press the button ([ADR-0032](docs/adr/0032-pulling-from-a-git-remote.md)).

### Changed
- **CLI providers can edit the project on runs you start.** The Claude, Codex and Gemini CLI presets now let the tool edit
  files in the project folder when a person started the run and the factory has a folder; scheduled and CI runs, and runs
  without a folder, still only propose files to apply. The run marks such steps "Edits files"
  ([ADR-0031](docs/adr/0031-cli-providers-may-edit-the-project.md)).

### Security
- **Credential files are ignored by default**: `.env` and `.env.*` (not `.env.example`), `.npmrc`, `.netrc`, `*.pem`,
  `*.key`, `*.p12`, `*.pfx` and SSH private keys no longer reach a prompt through a broad include pattern. Switching one
  off shows a warning, the context inspector alerts when an included file looks like a credential, and imported
  workflows, project flow files and templates can never switch these off.

## [0.5.0] - 2026-12-03

### Added
- **Settings → Providers lists the providers you have added.** The list (and the default-provider select) starts with the
  Claude API and Claude CLI; **Add provider** offers the shipped ones you have not added yet (Codex CLI, Gemini CLI,
  OpenAI API, a local model), then custom API and CLI entries. A shipped provider you remove goes back to that menu
  ([ADR-0029](docs/adr/0029-recommended-models-across-provider-families.md)).
- **Apply recommended picks the best-fitting model per step kind across all your ready providers** (the tier is read
  from the model name, ties go to your default provider), instead of always choosing the Claude CLI. The Codex CLI,
  Gemini CLI and OpenAI presets ship current model lists with one id per tier.
- Long helper text on the Skills, Models, General, Providers, Integrations and factory screens is now one line plus an
  accessible info tooltip.

### Changed
- **Faster start and a smaller package.** The window no longer waits for the whole run history to be read: each run
  keeps a small `summary.json` (older runs are indexed once and backfilled), and recovery of interrupted runs runs while
  the window loads. The renderer and the main process are minified, Zod is no longer loaded by the renderer, only the
  English Chromium locale is shipped, and the dev-only mock API and its browser build are left out of the package. The
  app archive shrinks from about 8.4 MB to 1 MB.
- **Much less work while streaming.** Streamed tokens are merged before they cross to the UI, long outputs are parsed
  incrementally, pages that only list runs no longer re-render for every token, and blocks of a long answer that are
  scrolled out of view skip layout (`content-visibility`). Streaming 600 KB through the run page, the renderer used
  about 3.1 s of CPU before and about 1.3 s now (scripting down 79%, layout and style down 54%), the end-of-run
  heap went from 28 MB to 20 MB, and the 110-130 ms long task is gone.
- Settings, providers, finished-run spend and executable lookups are cached instead of being read again on every call;
  one model step keeps at most 2,000,000 characters of output; the spellchecker is off, so Linux no longer downloads
  dictionaries. Adding an event to an older run no longer reads its whole audit trail.
- `npm run bench:startup` and `npm run bench:streaming` measure launch time (with a seeded run history) and renderer
  load while a long answer streams.
- The README now says that the AppImage needs FUSE 2 (`libfuse2`) on distributions that do not ship it, and how to run
  it without.

## [0.4.0] - 2026-12-03

### Changed
- **The app is now called Forgeloop** ([ADR-0026](docs/adr/0026-renaming-the-app-to-forgeloop.md)). Existing installs
  carry over on their own: on the first start, the data folder (`AI Factory`) is copied to `Forgeloop`. Factories, run
  history, settings, window position and theme come along, and saved API keys and tokens keep decrypting. The old folder
  is left untouched; delete it once you are happy. On macOS the system may ask once whether Forgeloop may use the
  *AI Factory Safe Storage* keychain item: choose *Always Allow*.
- Workflow exports and `.factory/flows/*.flow.json` are written as `"format": "forgeloop.workflow"`. Files with the old
  `ai-factory.workflow` tag still import. Older versions cannot import the new tag.
- The generated part of a pull request description is marked `<!-- forgeloop:begin/end -->`. Descriptions with the old
  `ai-factory` markers are still recognised, and the next update rewrites them.
- Packages are named `Forgeloop-<version>-…`, the Linux executable and desktop entry are `forgeloop`, and the app id is
  `dev.forgeloop.app`. Remove the old AppImage, `.deb` (`ai-factory`) or `AI Factory.app` once the new one runs.

### Added
- **Model strategy** ([#47](https://github.com/nevespvasco/forgeloop/issues/47), [ADR-0025](docs/adr/0025-model-strategy-per-step-kind.md)):
  a provider and model per step kind, app-wide (Settings → Models) and per factory (Design tab → Model strategy:
  *Single model* or *By step kind*). **Apply recommended…** suggests a strong model to plan and review, a balanced one to
  generate, refine and test and a fast one for docs, from the providers you have enabled, and applies it only after you
  confirm. The Design tab shows which provider · model every step will use and why; runs freeze the mapping and record
  the provider, model and reason per step.
- **Daily limits per provider and in tokens, with a forecast** ([#50](https://github.com/nevespvasco/forgeloop/issues/50),
  [ADR-0028](docs/adr/0028-daily-limits-per-provider-and-forecast.md)): cap a day (from local midnight) in USD and/or in
  tokens, for all providers together (Settings → General → Daily limits) or for one provider (its editor). Tokens count
  whether or not a provider is priced, so a CLI on a subscription can be held to a daily allowance. Settings show
  today's use against each limit. A new run is refused when a limit it would use is already reached; a provider's limit
  only blocks runs that call that provider, and a run in progress is never stopped. Before you press Run, the Run tab
  estimates the next run from the factory's recent runs: it asks to confirm when a typical run would pass a limit, and
  notes when only the costliest recent run would.
- **Custom templates** ([#55](https://github.com/nevespvasco/forgeloop/pull/55),
  [ADR-0027](docs/adr/0027-custom-templates-from-factories.md)): **Save as template…** in a factory's actions menu adds
  it under **Your templates** on the Templates page, where its name, description and group can be edited or it can be
  deleted. A template keeps the steps, prompts and context settings, never the project folder, command trust, schedule,
  budget or pin, so a factory made from it always starts untrusted and unscheduled. Step provider and model choices are
  kept, and cleared when that provider no longer exists.
- **Stage strip on the run view**: a card per top-level step above the step list, with status, duration, a short detail
  (exit code, loop iteration, parallel width, skip reason) and the model it used. A step that has not started shows the
  model that would be picked now, marked *expected*. Clicking a card opens that step in the list.
- **Choose the project folder first** ([#46](https://github.com/nevespvasco/forgeloop/issues/46),
  [ADR-0024](docs/adr/0024-project-folder-first.md)): a new factory asks for its project folder up front, and Run warns
  when a step needs one that is not set.

### Fixed
- The template check no longer flags previous-round outputs used inside loops
  ([#45](https://github.com/nevespvasco/forgeloop/issues/45)).

## [0.3.0] - 2026-12-03

### Added
- **GitHub and Notion integrations** (opt-in, off by default; [ADR-0016](docs/adr/0016-github-and-notion-integrations.md)):
  a *Work* page with an inbox (review requests, assigned issues, your pull requests, mentions, a Notion board) and a
  runs board; read an issue, pull request (comments, checks, diff) or Notion page; start a factory from it with the new
  `{{item}}` variable; send a result back as a GitHub comment, a new Notion page or appended text after previewing the
  exact content. GitHub Enterprise hosts, fine-grained tokens or the `gh` login, classic-token warnings.
- Templates *Review a pull request* and *Work on an issue*.
- Idempotent run start (`requestId`) and a daily spend ceiling ([ADR-0017](docs/adr/0017-run-start-guards-idempotency-and-daily-budget.md)).
- Workflows as files in the project: `.factory/flows/*.flow.json` ([ADR-0018](docs/adr/0018-workflows-as-files-in-the-project.md)).
- Setup checklist rows for the integrations; `Ctrl/⌘+6` opens Work; audit event `integration.published`.
- Gap analysis against a larger design: [docs/roadmap-gaps.md](docs/roadmap-gaps.md).
- Skills: steps can inline a skill (a folder with `SKILL.md`, optional text references) into their system prompt.
  Discovery in `.factory/skills`, `.claude/skills` and `.agents/skills`, plus your own `~/.claude/skills` (off by default)
  and skills imported from GitHub, pinned to a commit. A skill is used only after you trust its exact content (sha256),
  scripts are never read or run, and a `skill.used` audit event is recorded. See ADR-0020.
- Settings → Skills, a skill picker on steps and factories, and "Use a security skill if one is available" on the Code
  review and Parallel review templates.
- **Pull request checks** (opt-in, off by default; [ADR-0022](docs/adr/0022-following-pull-request-checks-and-proposing-fixes.md)):
  follow a pull request and see its check runs, polled only while the app is open with conditional requests (ETag), back-off
  and a cap of 20 followed pull requests. `integrations.getPrStatus`, `ciWatches`, `watchPr`, `updateWatch`, `unwatchPr`,
  `refreshWatch`, `fixNow`; `WorkItemDetail.pr` gains optional `headSha` and `checks`.
- **Proposed fixes for failing checks** (a second switch, plus one per pull request): at most one run per head commit
  (`requestId = ci-fix:<repo>#<n>:<sha>`), bounded attempts per pull request, counted against the daily budget, failure
  logs capped and scrubbed and passed as data; the run stops at an approval gate. New template *Fix failing CI*, run
  trigger `ci`.
- **Push after confirmation** (`integrations.pushFix`, event `git.pushed`): never forces, pushes only the pull request's
  branch to the remote that points at its repository, refuses repositories whose own config would run a program
  ([ADR-0021](docs/adr/0021-pushing-a-fix-to-the-pull-request-branch.md)).
- **PR description sync**: the AI-written part of a description lives between `<!-- ai-factory:begin sha=… -->` and
  `<!-- ai-factory:end -->`, is marked out of date when new commits land, and is updated through a new publish target
  (`github-pr-description`) with the usual preview and digest; human text is never changed
  ([ADR-0023](docs/adr/0023-the-ai-section-of-a-pull-request-description.md)). New template *Refresh the PR description*.
- Extra token permissions for these features: Checks (read), Actions (read), Pull requests (write); documented in the README.

### Changed
- Renderer redesign finished, with animated theme switches.
- The "no other network calls" rule now reads: model endpoints you configure plus the GitHub / Notion hosts you switch on; the only background polling is for pull requests you follow, while the app is open.
- `settings.set` rejects (instead of throwing synchronously) when integration settings are invalid.

## [0.2.0] - 2026-12-03

### Added
- Cost tracking: per-provider price lists, estimated cost per step and run, factory budgets (max cost / tokens).
- Command steps (run tests and linters) with mandatory approval unless the factory is trusted; env allow-list.
- Conditional steps (`when`), parallel step groups, reject-with-feedback retries, resume from the failed step.
- Git integration: status, real diffs before overwriting, branch creation, committing applied files, `{{diff}}`.
- Full-text search across run history, scheduled runs (while the app is open), setup checklist, read-only flow graph.
- Templates: test-and-fix loop, parallel review; code review now uses `{{diff}}`.
- Agent instructions (`AGENTS.md`), glossary (`CONTEXT.md`), architecture decision records (`docs/adr`), security policy.

### Changed
- Sidebar auto-collapses at narrow widths; tooltips no longer clip.
- Linux launcher entry sets `StartupWMClass` / `desktopName`.

### Fixed
- Dev-only hot reload duplicating stores so run events stopped updating.

## [0.1.0] - 2026-12-03 (internal, never published)

Initial implementation: Electron + React app, Claude API / OpenAI-compatible / CLI providers, multi-step factories
with gates and loops, project context, memory, artifacts, run history and audit trail, export/import, templates,
settings, command palette, Linux AppImage/deb packaging, CI and release workflows.
