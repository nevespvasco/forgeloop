# Architecture decision records

Short records of decisions that shaped Forgeloop, with the reasons, so they are not re-argued by accident.
Format: Status · Context · Decision · Consequences · Alternatives considered. See [template.md](template.md).

To change a decision, write a new ADR that supersedes the old one (set the old one's status to
`Superseded by ADR-NNNN`); do not rewrite history.

| ADR | Decision | Status |
| --- | --- | --- |
| [0001](0001-electron-desktop-shell.md) | Electron desktop shell | Accepted |
| [0002](0002-layered-architecture-pure-core.md) | Layered architecture with a pure-Node core | Accepted |
| [0003](0003-zod-schemas-as-source-of-truth.md) | Zod schemas as the single source of truth | Accepted |
| [0004](0004-typed-ipc-and-electron-hardening.md) | One typed IPC channel and Electron hardening | Accepted |
| [0005](0005-credentials-in-os-keychain.md) | Credentials in the OS keychain, one blob per provider | Accepted |
| [0006](0006-provider-abstraction.md) | Three provider kinds behind one streaming interface | Accepted |
| [0007](0007-sequential-engine-gates-loops.md) | Sequential engine with gates, loops and single-pass templates | Accepted |
| [0008](0008-run-persistence-and-audit-trail.md) | Runs persisted as a snapshot plus an append-only event log | Accepted |
| [0009](0009-artifact-application-safety.md) | Applying model-proposed files is confined and re-derived | Accepted |
| [0010](0010-command-steps-approval-and-trust.md) | Command steps: approval by default, untrusted imports | Accepted |
| [0011](0011-cost-as-user-priced-estimates.md) | Cost as user-priced estimates, with budgets | Accepted |
| [0012](0012-parallel-and-conditional-steps.md) | Parallel groups, conditions and non-nesting composition | Accepted |
| [0013](0013-scheduler-while-app-open.md) | Scheduler runs only while the app is open | Accepted |
| [0014](0014-git-via-execfile-hardened.md) | Git through `execFile` with hardened flags | Accepted |
| [0015](0015-renderer-mock-api.md) | Renderer developed against an in-memory mock API | Superseded by 0102 |
| [0016](0016-github-and-notion-integrations.md) | GitHub and Notion: opt-in, host-pinned, write only after confirmation | Accepted |
| [0017](0017-run-start-guards-idempotency-and-daily-budget.md) | Run start guards: idempotency key and daily budget | Accepted |
| [0018](0018-workflows-as-files-in-the-project.md) | Workflows as files in the project | Accepted |
| [0019](0019-renderer-visual-system.md) | Renderer visual system: neutral surfaces, one signal colour, a fixed type scale | Accepted |
| [0020](0020-skills-untrusted-instructions.md) | Skills are untrusted instructions, trusted by content hash | Accepted |
| [0021](0021-pushing-a-fix-to-the-pull-request-branch.md) | Pushing a fix: confirmed, never forced, pinned to the PR's repository | Accepted |
| [0022](0022-following-pull-request-checks-and-proposing-fixes.md) | Following pull request checks and proposing fixes (opt-in polling, bounded) | Accepted |
| [0023](0023-the-ai-section-of-a-pull-request-description.md) | The AI section of a pull request description: marked, previewed, human text untouched | Accepted |
| [0024](0024-project-folder-first.md) | The project folder is chosen first: a first step for new factories, Context before Design | Accepted |
| [0025](0025-model-strategy-per-step-kind.md) | Model strategy: provider and model per step kind, one pure resolver, a recommended preset the user applies | Accepted |
| [0026](0026-renaming-the-app-to-forgeloop.md) | Renaming the app to Forgeloop: write the new name, keep reading the old one, copy the data folder | Accepted |
| [0027](0027-custom-templates-from-factories.md) | Custom templates: saved from a factory, never carrying trust, schedule, budget or project | Accepted |
| [0028](0028-daily-limits-per-provider-and-forecast.md) | Daily limits per provider and in tokens, with a forecast from recent runs before each run | Accepted |
| [0029](0029-recommended-models-across-provider-families.md) | Recommended models fit each step kind across all ready providers; shipped providers are added, not always listed | Accepted |
| [0030](0030-context-ignore-defaults.md) | Context ignore defaults are user-editable, and credential files are defaults | Accepted |
| [0031](0031-cli-providers-may-edit-the-project.md) | CLI providers may edit the project on attended runs; unattended runs and runs without a folder only propose | Accepted |
| [0032](0032-pulling-from-a-git-remote.md) | Pulling from a git remote: user-triggered, fast-forward only, hardened like a push | Accepted |
| [0033](0033-opening-a-pull-request-from-a-run.md) | Opening a pull request from a run: one step, always approved, planned in core and re-checked before it writes | Accepted |
| [0034](0034-cli-command-access.md) | The Claude CLI may run commands: levels, an ask-first list, and a private approval bridge | Accepted |
| [0035](0035-device-targets-for-command-steps.md) | Device targets for command steps: structured, approved first, one holder per device | Proposed |
| [0036](0036-device-steps-for-emulators-and-simulators.md) | Device steps for emulators and simulators: a step with optional actions, no shell | Accepted |
| [0037](0037-step-difficulty-tiers-and-loop-escalation.md) | Step difficulty tiers, a three-row tier mapping, planner suggestions, and escalation inside loops | Accepted |
| [0038](0038-the-app-updates-itself-from-github-releases.md) | The app updates itself from its GitHub releases, on by default, and installs only when the user can afford it | Accepted |
| [0039](0039-following-checks-is-chosen-per-factory.md) | Following checks is chosen per factory: `afterOpen` on the pull-request step replaces the global fix-factory picker | Accepted |
| [0040](0040-model-discovery-from-the-configured-endpoint.md) | Model discovery from the configured endpoint, with the saved list as the fallback | Accepted |
| [0041](0041-setup-page-wizard-and-recent-projects.md) | One Setup page, a new-factory wizard, and recent project folders | Accepted |
| [0042](0042-defaults-for-new-factories.md) | Defaults for new factories, saved from a factory or Settings, never including safety switches | Accepted |
| [0043](0043-projects-inherited-by-factories.md) | Projects, inherited by factories with per-field overrides; the task kept on the factory; a setup proposed from it | Accepted |
| [0044](0044-archiving-and-cleaning-up.md) | Archiving and cleaning up: a project tree in the sidebar, archived runs, and deleting with a choice about runs | Accepted |
| [0045](0045-editable-templates-and-the-two-creation-flows.md) | Editable templates (update or copy) and two ways to create a factory | Accepted |
| [0046](0046-every-factory-belongs-to-a-project.md) | Every factory belongs to a project chosen at creation; the project owns the folder, files and workspace; copying stays | Accepted |
| [0047](0047-one-way-to-start-names-are-unique-and-editable.md) | One way to start a factory; names unique per project and editable; one AI setup dialog; no per-run provider | Accepted |
| [0048](0048-no-compatibility-with-pre-release-data.md) | No compatibility code for data written by earlier pre-release versions | Accepted |
| [0049](0049-the-claude-cli-gets-skills-only-through-the-app.md) | The Claude CLI gets skills only through the app; the planner asks for open questions only when there are some | Accepted |
| [0050](0050-step-kind-colours-and-animated-open-close.md) | Step kinds get their own colours; things that open and close slide | Accepted |
| [0051](0051-model-presets-and-provider-tier-tables.md) | Model presets and one tier table per provider; the per-kind mapping is gone | Accepted |
| [0052](0052-autonomy-policies.md) | Autonomy policies: one configurable policy replaces the fixed approval rules; supervised stays the default | Accepted |
| [0053](0053-acp-client-provider.md) | ACP agents as a provider: the app is the client, one approval engine, cost read live | Accepted |
| [0054](0054-agent-files-and-terminals-through-the-app.md) | An agent's files and terminals go through the app, with a staging layer | Accepted |
| [0055](0055-agent-sessions-across-steps.md) | Agent sessions across steps, configuration options and resume | Accepted |
| [0056](0056-forgeloop-tools-plans-and-questions-for-acp-agents.md) | Forgeloop's tools, plans, questions and screenshots for ACP agents | Accepted |
| [0057](0057-forgeloop-as-an-acp-agent.md) | Forgeloop as an ACP agent: editors run a project's factories through a private relay | Accepted |
| [0058](0058-narrower-limits-never-above-wider-ones.md) | A narrower limit is never above a wider one, and a run stops at a daily limit | Accepted |
| [0059](0059-presets-carry-models.md) | A preset carries the models too; a factory picks one and follows it | Accepted |
| [0060](0060-model-levels-and-built-in-preset-models.md) | Model levels are configurable, and every preset can mix providers | Accepted |
| [0061](0061-questions-with-suggested-answers.md) | Questions with suggested answers, one at a time, for any model step | Accepted |
| [0062](0062-start-over-erases-the-data-folder-and-restarts.md) | Start over erases the data folder and restarts the app; refused during a run | Accepted |
| [0063](0063-recommendations-spread-across-providers.md) | Recommended models are chosen together and spread across providers that fit equally | Accepted |
| [0064](0064-suggested-first-and-conditional-questions.md) | The suggested answer comes first, and questions can depend on earlier answers | Accepted |
| [0065](0065-running-the-app-web-several-platforms-on-demand.md) | Running the app: a web platform, several platforms per step, and a Run app button | Accepted |
| [0066](0066-typesafe-judged-conditions.md) | TypeSafe judgments for step and loop conditions: opt-in, and doubt goes to a human | Accepted |
| [0067](0067-typesafe-in-the-planner.md) | TypeSafe in the planner: step difficulty as a Score and skills as Noul, behind its own switch | Accepted |
| [0068](0068-typesafe-reads-failing-checks.md) | TypeSafe reads a failing pull request's logs and suggests a re-run, behind its own switch | Accepted |
| [0069](0069-reading-provider-allowance-windows.md) | Reading provider allowance windows: the Claude CLI's 5-hour and weekly limits, shown with their resets | Accepted |
| [0070](0070-spending-fewer-tokens-per-run.md) | Spending fewer tokens per run: count cached input, fail cut-off answers, shorten long command output, cache only planned reads | Accepted |
| [0071](0071-needs-you-usage-history-and-refine.md) | One list of what needs you, a usage page, factory version history and suggestion-only prompt help | Accepted |
| [0072](0072-for-each-item-steps.md) | For each item: a controlled fan-out, off by default | Accepted |
| [0073](0073-trusting-skill-packs.md) | Trusting skill packs: a review queue, batch trust by hash and an import that outlives the screen | Accepted |
| [0074](0074-resume-continues-from-answers-and-current-models.md) | Resume continues from the answers given and reads the model choice again | Accepted |
| [0075](0075-scanning-skill-content.md) | Scanning skill content: a built-in, offline first look that points the reviewer at risky lines | Accepted |
| [0076](0076-provider-time-limit-is-a-limit-on-silence.md) | The provider time limit is a limit on silence, not a total budget | Accepted |
| [0077](0077-optional-external-skill-scanner.md) | An optional installed skill scanner (Cisco skill-scanner) as a second opinion, run only on request | Accepted |
| [0078](0078-editing-steps-with-ai.md) | Editing steps with AI: add steps at a place, or rewrite one, without redrafting the flow | Accepted |
| [0079](0079-order-of-actions.md) | The order of actions: one rule for button rows, title bars and menus | Accepted |
| [0080](0080-memory-is-for-what-the-project-docs-do-not-say.md) | Memory is for what the project's docs do not say: no run reports, entries grouped by who reads them | Accepted |
| [0081](0081-unsigned-macos-builds-replace-their-own-bundle.md) | An unsigned macOS build replaces its own bundle to update | Accepted |
| [0082](0082-home-composer-drafts-a-factory-for-review.md) | Home opens on a composer that drafts a factory for review | Accepted |
| [0083](0083-linear-and-slack-integrations.md) | Linear as a work source and Slack as a publish target | Accepted |
| [0084](0084-follow-ups-the-agent-proposes.md) | Follow-ups the agent proposes: written down, never started by the run | Accepted |
| [0085](0085-project-autopilot.md) | Project autopilot: from an assigned task to a green pull request, unattended | Superseded by 0109 (the assisted app) |
| [0086](0086-renderer-ui-kit.md) | The renderer is built on a shared component kit, in the app's own colours, dark only | Accepted |
| [0087](0087-home-a-conversation-that-drafts-a-factory.md) | The first page is a conversation that drafts a factory; nothing is saved until Create | Accepted (amends 0082) |
| [0088](0088-pages-composed-from-kit-primitives.md) | The factory, work and list pages are composed from the kit's primitives | Accepted |
| [0089](0089-kit-charts-and-agent-items.md) | Charts, run pieces and indicators are the kit's items, fed with the app's real data | Accepted |
| [0090](0090-new-kit-items-and-compact-density.md) | Pieces the kit lacked become new kit items; the app runs one density step tighter | Accepted |
| [0091](0091-kit-screen-bodies.md) | The kit's screens come as frameless bodies; the board uses one, the others stay as they are | Accepted |
| [0092](0092-one-overflow-menu-and-neutral-notices.md) | One overflow menu per title bar; selection and notices without colour | Accepted |
| [0093](0093-a-second-edition-in-the-same-repository.md) | A second, autonomous edition in the same repository | Proposed |
| [0094](0094-nothing-in-production-and-a-fixed-spine.md) | Nothing in production, and a fixed spine for every task | Proposed |
| [0095](0095-merging-on-the-integration-branch-only.md) | Merging on the integration branch, only on a human approval | Proposed |
| [0096](0096-writing-back-to-linear-and-notion.md) | Writing back to Linear and Notion, and one source per project | Proposed |
| [0097](0097-moving-a-task-state-and-seeing-production.md) | Moving a state last-word-wins, and a read-only look at production | Proposed |
| [0098](0098-commands-and-environment-files-of-a-worktree.md) | Detected commands and a filtered environment for each worktree | Proposed |
| [0099](0099-projecting-the-allowance-window.md) | Cost: sizing, a global evaluation and a reserve in the allowance window | Proposed |
| [0100](0100-limited-sub-agents-and-a-model-per-role.md) | Limited sub-agents and a model per role | Proposed |
| [0101](0101-skills-in-the-autonomous-edition.md) | Skills: the project first, then a pinned allow-list with a clean scan | Proposed |
| [0102](0102-the-ui-preview-runs-the-real-engine.md) | The UI preview runs the app's own run engine | Accepted |
| [0103](0103-task-coverage-and-code-review-in-the-verify-loop.md) | Task coverage and code review in the verify loop, and fixes that verify again | Proposed |
| [0104](0104-fixes-from-submitted-reviews.md) | Fixes from submitted reviews, with a hold for sensitive paths | Proposed |
| [0105](0105-evidence-per-commit-and-a-risk-band.md) | Evidence per commit, a risk band, and a merge gate that reads them | Proposed |
| [0106](0106-conflicts-and-overlapping-pull-requests.md) | Conflicts with the integration branch, and pull requests that overlap | Proposed |
| [0107](0107-an-offline-secret-scan-of-the-diff.md) | An offline secret scan of the diff | Proposed |
| [0108](0108-the-loop-learns-and-is-measured.md) | What the loop reads, what it learns, and how it is measured | Proposed |
| [0109](0109-obsidian-vault-integration.md) | Obsidian vault integration: publish, work items, read-only context and an autopilot source | Proposed |
| [0110](0110-forgeloop-is-attended-only.md) | Forgeloop is attended only: no project autopilot, no automatic approval | Accepted |
| [0111](0111-the-two-apps-open-each-other.md) | The two apps open each other (a switch in the sidebar, found and started without a shell) | Accepted |
| [0112](0112-solo-projects-merge-without-an-approval.md) | Solo projects: merging without an approval, on the checks alone | Proposed |
| [0113](0113-resume-continues-inside-loops-and-groups.md) | Resume continues inside loops and groups, with a fresh set of rounds | Accepted |
| [0114](0114-reading-fenced-blocks-in-model-output.md) | One reader for fenced blocks in model output, and a cut-short file is never applied | Accepted |
| [0115](0115-reviewers-read-the-files-and-never-judge-a-cut-copy.md) | Reviewers read the files and never judge a cut copy | Accepted |
| [0116](0116-verification-remembers-passes-and-stops-without-progress.md) | Verification remembers what passed and stops when it goes nowhere | Accepted; last round superseded by 0155 |
| [0117](0117-large-autopilot-tasks-are-built-in-slices.md) | Large Autopilot tasks are built in slices | Accepted (narrowed by ADR-0142) |
| [0118](0118-failures-are-kept-in-a-ledger-not-in-memory.md) | Failures are kept in a ledger, not in memory | Accepted |
| [0119](0119-a-manager-finds-the-cause-and-fixes-once.md) | A manager finds the cause and a person lets it fix once | Accepted |
| [0120](0120-the-edition-manager-retries-a-failed-task-once.md) | In Autopilot the manager may retry a failed task run once | Accepted |
| [0119](0119-autopilot-tasks-always-have-a-way-out.md) | Autopilot tasks always have a way out | Accepted |
| [0121](0121-files-per-pass-failed-checks-and-ports-in-the-shared-engine.md) | Files read again every pass, a check that cannot run is a failing round, and a check that refuses a server it did not start | Accepted |
| [0122](0122-a-reviewer-that-gave-no-answer-is-not-a-finding.md) | A reviewer that gave no usable answer is not a finding about the code | Accepted |
| [0123](0123-the-text-of-a-ticket-is-closed-between-marker-lines.md) | The text of a ticket is closed between marker lines | Accepted |
| [0124](0124-the-edition-shows-failures-that-repeat.md) | The Autopilot edition shows failures that repeat | Accepted |
| [0125](0125-a-wall-clock-limit-for-each-kind-of-model-step.md) | A wall-clock limit for each kind of model step | Accepted |
| [0126](0126-files-an-agent-may-not-change-are-put-back-before-review.md) | Files an agent may not change are put back before review | Accepted |
| [0127](0127-a-small-evaluation-harness-for-the-verification-loop.md) | A small evaluation harness for the verification loop | Accepted |
| [0128](0128-verification-stops-polishing-documents-and-conceptual-tasks-are-asked-about.md) | Verification stops polishing documents, and conceptual tasks are asked about before they start | Accepted |
| [0129](0129-a-task-tells-what-it-used-and-can-be-written-to.md) | A task tells what it used, never stops for it, and can be written to | Accepted |
| [0130](0130-the-claude-cli-starts-no-mcp-servers-of-its-own.md) | The Claude CLI starts no MCP servers of its own | Accepted |
| [0131](0131-the-task-coverage-review-fails-only-on-the-core-of-the-task.md) | The task coverage review fails only on the core of the task | Accepted |
| [0132](0132-the-claude-cli-continues-one-conversation-per-phase.md) | The Claude CLI continues one conversation per phase | Accepted |
| [0133](0133-the-engine-keeps-the-slice-ledger.md) | The engine keeps the slice ledger, and the compaction window follows the model | Accepted |
| [0134](0134-a-task-s-app-runs-from-its-worktree-on-a-press.md) | A task's app runs from its worktree on a press | Accepted |
| [0135](0135-each-step-asks-the-claude-cli-for-an-effort.md) | Each step asks the Claude CLI for an effort | Accepted |
| [0136](0136-new-tasks-may-go-to-another-tool-than-the-source.md) | New tasks may go to another tool than the source | Accepted |
| [0137](0137-a-local-code-quality-server-set-up-from-the-app.md) | A local code quality server, set up from the app | Accepted |
| [0138](0138-a-task-starts-again-from-the-branch-its-work-is-on.md) | A task starts again, once, from the branch its work is on | Accepted |
| [0139](0139-a-task-is-checked-against-what-it-depends-on-before-it-starts.md) | A task is checked against what it depends on before it starts | Accepted |
| [0140](0140-the-autopilot-edits-its-own-worktree.md) | The autopilot edits its own worktree | Accepted |
| [0141](0141-the-plan-meets-the-task-and-the-format-check-runs.md) | The plan meets the task, another attempt is not a base, and the format check runs | Accepted |
| [0142](0142-only-xl-tasks-are-built-in-slices.md) | Only XL tasks are built in slices | Accepted |
| [0143](0143-workflow-folders-with-prompts-as-markdown.md) | Workflow folders with prompts as Markdown | Accepted |
| [0144](0144-route-steps-choose-the-next-step.md) | Route steps choose the next step | Accepted |
| [0145](0145-gates-open-on-a-condition-and-ask-for-a-choice.md) | Gates open on a condition and may ask for a choice | Accepted |
| [0146](0146-named-roles.md) | Named roles that steps take | Accepted |
| [0147](0147-rubric-scores-after-a-run.md) | Rubric scores after a run | Accepted |
| [0148](0148-a-run-records-its-commit-and-can-be-compared.md) | A run records its commit and can be compared with another preset | Accepted |
| [0149](0149-factories-follow-their-template-s-versions.md) | Factories follow their template's versions | Accepted |
| [0150](0150-checks-that-fail-on-the-base-are-not-the-tasks-and-get-a-task-of-their-own.md) | Checks that fail on the base are not the task's, and get a task of their own | Accepted |
| [0151](0151-test-scripts-are-found-by-what-they-are-and-the-model-is-told-what-it-may-run.md) | Test scripts are found by what they are, and the model is told what it may run | Accepted |
| [0152](0152-what-a-test-run-wrote-is-not-part-of-the-change.md) | What a test run wrote is not part of the change | Accepted |
| [0153](0153-the-pull-request-describes-the-change-and-the-checks-the-app-ran.md) | The pull request describes the change and the checks the app ran | Accepted |
| [0154](0154-a-task-keeps-what-a-person-sees-unless-it-asks.md) | A task keeps what a person sees unless it asks to change it | Accepted |
| [0155](0155-the-last-verification-round-reruns-only-what-the-fixes-touched.md) | The last verification round reruns only what the fixes touched | Accepted; project checks in the last round superseded by 0172 |
| [0156](0156-the-app-runs-the-end-to-end-specs-a-change-touches.md) | The app runs the end-to-end specs a change touches | Accepted |
| [0157](0157-the-autopilot-installs-the-browsers-its-tests-need.md) | The autopilot installs the browsers its tests need | Accepted |
| [0158](0158-the-autopilot-runs-any-command-inside-a-sandbox.md) | The autopilot runs any command inside a sandbox | Accepted |
| [0159](0159-a-task-may-be-planned-on-the-strong-model-and-built-on-the-middle-one.md) | A task may be planned on the strong model and built on the middle one | Accepted |
| [0160](0160-tests-an-agent-weakened-are-found-by-the-app.md) | Tests an agent weakened are found by the app | Accepted |
| [0161](0161-a-review-answers-each-criterion-of-the-task.md) | A review answers each criterion of the task | Accepted |
| [0162](0162-the-model-may-add-the-cheap-review-categories.md) | The model may add the cheap review categories | Accepted |
| [0163](0163-a-layer-that-changed-needs-a-test.md) | A layer that changed needs a test | Accepted |
| [0164](0164-checks-run-what-the-integration-branch-says.md) | The checks run what the integration branch says | Accepted |
| [0165](0165-a-trial-says-what-the-merge-gate-would-do.md) | A trial says what the merge gate would do | Accepted |
| [0166](0166-a-run-does-not-start-beside-work-that-exists-and-cannot-run-forever.md) | A run does not start beside work that exists, and no call runs forever | Accepted |
| [0167](0167-a-change-to-the-ui-with-no-spec-runs-the-whole-end-to-end-script.md) | A change to the UI with no spec runs the whole end-to-end script | Accepted |
| [0168](0168-the-plan-names-pages-to-capture-and-pictures-lose-their-metadata.md) | The plan names pages to capture, and pictures lose their metadata | Accepted |
| [0169](0169-nothing-a-command-started-outlives-it-and-a-round-that-cannot-help-stops.md) | Nothing a command started outlives it, and a round that cannot help stops | Accepted |
| [0170](0170-a-round-s-reviewers-run-side-by-side.md) | A round's reviewers run side by side | Accepted |
| [0171](0171-unmeasured-ways-of-working-are-off-until-switched-on.md) | Unmeasured ways of working are off until switched on | Accepted |
| [0172](0172-the-confirming-round-does-not-run-a-command-again-on-the-same-files.md) | The confirming round does not run a command again on the same files | Accepted |
| [0173](0173-autopilot-runs-leave-out-the-person-s-advisor-model.md) | Autopilot runs leave out the person's advisor model | Accepted |
| [0174](0174-the-queue-waits-on-a-shared-cause-and-tasks-start-from-the-newest-base.md) | The queue waits on a shared cause, and tasks start from the newest base | Accepted |
| [0175](0175-a-late-finding-gets-one-fix-round.md) | A late finding gets one fix round | Accepted |
| [0176](0176-the-same-files-are-not-judged-twice-and-a-late-disagreement-waits-for-a-person.md) | The same files are not judged twice, and a late disagreement waits for a person | Accepted |
| [0177](0177-nothing-hidden-one-purpose-per-screen.md) | Nothing hidden, and one purpose per screen | Accepted |
| [0178](0178-the-autopilot-interface-has-one-place-for-each-thing.md) | The Autopilot interface has one place for each thing | Accepted |
| [0179](0179-the-app-asks-before-it-closes-with-unsaved-edits.md) | The app asks before it closes with unsaved edits | Accepted |
| [0180](0180-every-step-of-a-task-can-be-read-in-full.md) | Every step of a task can be read in full | Accepted |
