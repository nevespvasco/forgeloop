# Forgeloop usability review

December 2026 · app version on `main` at `c098283`

> **Status.** Most of this review was implemented on `feat/usability-review`. Not done, and why:
> the page-shortcut order (E-5; the code records a decision to keep existing keys), a "Previous runs" list and item
> deep links (I-25, E-14), the file tree's keyboard model (A-2), number-field clamping (I-18), schedule drafts across
> tabs (I-17), a settings export (E-1), "allow for the rest of the run" on CLI permission prompts (E-8), session-wide
> unsaved-edit prompts when leaving Settings or pressing Ctrl+1…6 (I-2 covers only switching providers), and checking
> uncommitted local changes before "Apply" (I-12). Each needs a bridge or design change of its own.

## How this review was done

* **Walkthrough.** I used the renderer with `npm run dev:ui` (the in-memory mock API) at about 984 × 968 and at 720 × 800.
  I covered:
  * Setup: the first-launch banner, the setup checklist and setting up a provider.
  * A full run: creating a factory from a template, choosing a project folder, an approval gate, proposed files and "Apply all".
  * Afterwards: History, resuming a failed run, the Work inbox and board, the command palette, Memory and Settings.
* **Code reading.** I read every screen in `src/renderer/src`. Where the screen alone does not show what happens, I also read
  `src/core` (engine, run manager, doctor). Every finding below names the file and line, or says "seen" if I saw it on screen.
* **Not covered.** The real Electron app, a real model, macOS, a screen reader, and a truly empty first launch. The mock
  always starts with sample data, so the first-launch path comes from the code. See also "Notes on the mock" at the end.

Paths that start with `features/`, `lib/`, `state/` or `components/` are under `src/renderer/src/`.

**Severity**

* **Critical**: blocks the task, or risks data, money or security.
* **High**: likely drop-off or serious confusion.
* **Medium**: real friction with a workaround.
* **Low**: polish.

Each issue appears once, under the person it hurts most and the stage where it bites. "Also:" names other people it affects.
IDs (N-, I-, E-, A-) are used in the summary at the end.

---

## The short version

Forgeloop is careful and honest in the places that matter most:

* Approvals before anything is written or sent.
* Exact previews of context, publishes and diffs.
* Inline explanations, for example Resume versus Re-run.
* Solid keyboard groundwork.

The problems sit in three places:

1. **Getting to a first successful run.**
   * Several hops lead to a key field at the bottom of a long form.
   * The readiness signals contradict each other.
   * Nothing tells you what to do next.
2. **Settings that quietly do nothing.** In each case the screen looks fine:
   * an Include list left empty;
   * a pattern with commas;
   * a memory note or work item that no prompt reads;
   * a dollar budget with no prices;
   * a loop that hit its limit;
   * a Re-run that ignores your edits.
3. **Words and layout built for the author.** `{{files}}`, `HEAD`, "gate before", "tokens" and five names for the inherited
   model are written for the person who built the app. The thing you are building, the steps, sits below six screens of settings.

---

## 1. Novice (little or no software experience)

### 1.1 New user: first launch and setup

**N-1 · There is no guided path to a first successful run** · Critical (for a novice)
- **Where:**
  1. Factories shows a "Finish setting up" banner with **Open setup checklist** (`features/factories/FactoriesPage.tsx:49-63`).
  2. That opens Settings › Setup, the 7th of 8 tabs.
  3. **Open providers** follows (`features/settings/SetupSection.tsx:73-75`).
  4. Then you scroll to the end of the provider form. (Seen.)
- **Problem:**
  * Four hops and a scroll stand between launching the app and pasting a key.
  * The banner competes with two other primary buttons, **New factory** and **Browse templates** (`FactoriesPage.tsx:181,192`).
    So a novice can build a factory that cannot run.
- **Why it hurts:** A novice does not know what a "provider" is, and does not know that nothing works without one. The banner
  says "Factories need a model to run", which reads like a property of factories rather than a missing account.
- **Fix:**
  * Put the setup inside the banner itself: "Paste a Claude API key [______] [Save and test]", or "Use the Claude CLI
    (found / not found) [Use it]".
  * While no provider is ready, make the other two buttons secondary.
  * After success, show one next step: "Create your first factory from a template".

**N-2 · The API key is the last field on the provider form** · Critical (for a novice)
- **Where:** Settings › Providers › Claude API (`features/settings/ProviderEditor.tsx:453-470`). Seen.
- **Problem:** The order is Name, Description, Base URL, Default model, Suggested models, Requires an API key, a Pricing
  table, Daily limits, then the red **Remove from list** and **Save changes** buttons. Only after all that comes "API key"
  with its own **Save key**.
- **Why it hurts:**
  * The Save bar looks like the end of the form.
  * A novice who presses **Save changes** believes the key step is done.
  * Two Save buttons for one form is confusing at any level.
- **Fix:**
  * For providers that need a key, put "API key" directly under the title.
  * Fold Base URL, models, pricing and limits into an "Advanced" section that starts closed.
  * Keep one Save action per visible group.

**N-3 · Saving a key ends with a toast and nothing else** · High
- **Where:** `ProviderEditor.tsx:130-141` ("Key stored").
- **Problem:**
  * Any string is accepted, even a key from another vendor.
  * There is no automatic test.
  * The user is not asked to make this the default provider.
  * Nothing points to creating a factory.
- **Why it hurts:** The novice finds out the key was wrong only when the first run fails, several screens later.
- **Fix:**
  * Run **Test connection** right after saving.
  * Set the provider as the default if there is none yet (this also removes the permanent "Default provider" warning, I-24).
  * Then offer "Create your first factory".

**N-4 · The readiness signals contradict each other** · High
- **Where:** `state/catalog.ts:86-90` and `features/settings/ProvidersSection.tsx:126-127`, compared with `src/core/doctor.ts:60-71`.
- **Problem:**
  * A CLI provider counts as "Ready" as soon as it has a command string.
  * On a machine without `claude`, the Providers list says **Ready** while the banner says nothing is ready.
  * On a machine where `claude` is installed but not logged in, there is no banner at all. The doctor only checks that the
    file exists, so the first run fails partway through.
- **Why it hurts:** A novice cannot settle conflicting signals and will trust the green one.
- **Fix:**
  * Feed the doctor's per-CLI result into the list row, for example "Not installed" or "Installed (login not checked)".
  * Add a **Test** button on the row.

**N-5 · Setup rows say what to do, but have no button to do it** · Medium
- **Where:** `SetupSection.tsx:73`. Only check ids that contain "provider" get a button. CLI rows (`cli:<id>`), secret storage
  and the data folder get none. Seen: "Claude CLI · Needs attention · Fix: Enable "Claude CLI" in Settings → Providers".
- **Problem:**
  * The fix is a sentence, not a button.
  * The sentence sends you to Settings while you are already in Settings.
  * The command name shows with literal backticks: "`claude` is installed".
- **Fix:**
  * Give every check its own action, such as **Enable Claude CLI**, **Open Claude CLI settings** or **Reveal data folder**.
  * Render inline code instead of showing raw backticks.
  * The same raw backticks appear in Integrations ("Asks the `gh` command", `IntegrationsSection.tsx:257`).

**N-6 · "Test connection" errors give no way out** · Medium
- **Where:**
  * `Command "claude" was not found on this machine.` (`src/core/providers/registry.ts:105-107`)
  * `Could not reach …` (`http.ts:32-37`)
  * The callout shows only the raw message (`ProviderEditor.tsx:212-221`).
- **Problem:**
  * There is no "install it with…", "is Ollama running?" or link to the key field.
  * **Test connection** also quietly saves unsaved edits (`:471`).
- **Fix:**
  * Add a "Fix:" line and an action for each error code, as the Setup checklist already does.
  * Label the button **Save and test** when there are unsaved edits.

**N-7 · The Add provider menu is a list of bare names** · Medium
- **Where:** `ProvidersSection.tsx:53-67`. Seen: "Codex CLI, Gemini CLI, OpenAI API, Local model (Ollama), Custom
  Anthropic-compatible API, Custom OpenAI-compatible API, Custom CLI tool".
- **Problem:**
  * There is no hint about API versus CLI, about cost, or about which items need a key.
  * The preset descriptions exist, but only as the value of an editable "Description" field.
- **Why it hurts:** A novice cannot choose without knowing what an API, a CLI or "compatible" means.
- **Fix:**
  * Show a one-line description under each item, such as "Uses your Claude subscription · no key".
  * In the editor, show the description as read-only text under the title.

**N-8 · Jargon on the very first screens** · High
- **Where (all seen):**
  * the project folder dialog: "What the steps receive as `{{files}}`", "≈ 745 tokens", "Without a folder: steps that read
    {{files}} fail";
  * the Setup checklist: "found on PATH", "Needed for … {{diff}}";
  * the provider form: "Base URL", "INPUT $/MTOK";
  * the Context tab: "HEAD", "UPSTREAM ↑1", "A new worktree";
  * templates: "until the reviewer says LGTM", "the AI section of a pull request description".
- **Why it hurts:** Template syntax and git internals are noise to a novice. Each unknown word is a reason to stop.
- **Fix:**
  * Do one plain-language pass over first-run copy, for example "Files the model sees" instead of `{{files}}`, "size" instead of
    tokens, and "approved" instead of LGTM.
  * Explain "token" and "provider" once, in an InfoTip that the app reuses everywhere.
  * Keep the variable names in authoring screens, where they are needed.

**N-9 · "Use template" creates the factory at once and opens its most complex tab** · Medium
- **Where:** Templates › **Use template** (`features/templates/TemplatesPage.tsx:158`). Seen: the toast "Factory created" and
  the Design tab open immediately.
- **Problem:**
  * Browsing a template commits you to a new factory, which you must delete if you only wanted a look.
  * You land on the Design tab, about six screens of settings, rather than on **Run**, where the README's quick start says to
    go next.
- **Fix:**
  * Open a template preview with **Create factory**.
  * After the project-folder dialog, land on the Run tab with the task box focused.

**N-10 · Template cards count steps one way and describe them another** · Medium
- **Where:** Templates (seen):
  * "Plan, build and polish a feature" lists 4 bullets and says **5 steps**;
  * "Review a change" lists 4 bullets and says **2 steps**;
  * "Write tests for a module" lists 2 bullets and says **1 step**.
- **Problem:**
  * The step count uses `countLeafSteps`, which also skips command and device steps (`lib/steps.ts:191-196`). A factory with only
    commands shows "0 steps".
  * The README quick start points to "Templates → Implement a feature", which does not exist by that name.
- **Fix:**
  * Count every step, or drop the count and keep the bullets.
  * Update the README to the real template name.

### 1.2 Current user: running and reviewing

**N-11 · A run that "Succeeded" may have changed nothing, and the files are below the fold** · High
- **Where:**
  * "Proposed files" appears after the whole timeline (`features/runs/RunConsole.tsx:265`, `ArtifactsPanel.tsx:260`). Seen.
- **Problem:**
  * The header says **Succeeded**, but nothing has been written to the project yet.
  * On a long run the files panel is several screens down.
  * Neither the header nor the stage strip mentions it.
- **Why it hurts:** A novice assumes "Succeeded" means the code changed.
- **Fix:**
  * Add a header badge, "4 files proposed · not applied", that scrolls to the panel.
  * On success, add a callout: "Next: review and apply the proposed files".

**N-12 · The approval gate shows raw text, and "Reject" is unexplained** · High
- **Where:** `features/runs/ApprovalPanel.tsx:68,122-125,138-144`. Seen.
- **Problem:**
  * The output to approve is a 12-row monospace textarea of raw Markdown, with no rendered view, no "Prompt sent" and no copy.
  * **Reject** and **Reject & retry** sit side by side, and nothing says that Reject stops the run.
  * The feedback placeholder reads "The step re-runs with this as {{feedback}} and the rejected output as {{rejected}}".
- **Why it hurts:** Novices approve what they cannot read, or press Reject expecting their feedback to be used.
- **Fix:**
  * Show the rendered output, with a Markdown/Raw switch and an **Edit** toggle.
  * Name the buttons for what they do: **Stop run**, **Try again with feedback**, **Approve and continue**.
  * Placeholder: "What should change? The model sees this and its previous answer."

**N-13 · Run is enabled when the app already knows the run will fail** · Medium
- **Where:**
  * Run tab: "Claude API is not ready (no API key stored). The run will fail until it is configured." (seen)
  * The daily-limit "blocked" notice (`features/runs/RunTab.tsx:97-113,158,230`).
- **Problem:** The primary Run button stays enabled, so the only result is a failure.
- **Fix:**
  * Disable Run with the reason as its tooltip.
  * When another provider is ready, offer **Run with Claude CLI instead**.

**N-14 · Memory notes are often never used** · High
- **Where:**
  * The Memory page: "Notes that factories carry between runs, injected as {{memory}}" (`features/memory/MemoryPage.tsx:157`).
  * The Save to memory dialog (`SaveMemoryDialog.tsx:52`).
  * Memory reaches a prompt only if the prompt contains `{{memory}}` (`src/core/engine/engine.ts:466`).
  * Only 2 shipped template prompts do.
- **Why it hurts:** Novices save notes, then wonder why the model ignores them.
- **Fix:**
  * Plain wording: "Used only by steps whose prompt includes memory".
  * On each entry, list the factories that actually read it.
  * Offer **Add memory to this factory's prompts**.

**N-15 · Factory card actions are invisible until you hover** · Medium
- **Where:** `features/factories/factories.css:53-66` (`opacity: 0`). The Templates empty state tells you to "Open a factory's
  actions menu and choose Save as template…" (seen), but there is no visible menu to open.
- **Fix:** Always show the ⋯ button, at a lower contrast if needed. Keep the pin on hover.

**N-16 · "Edits files · Review the changes in Git"** · Medium
- **Where:** `features/runs/StepItem.tsx:70-72`.
- **Problem:** When a CLI provider edits files, the app shows no list or diff of the changes. A novice does not know how to
  "review in Git".
- **Fix:** List the files changed since the step started, using the existing DiffView.

**N-17 · Failure toasts disappear and lead nowhere** · Medium
- **Where:**
  * Error toasts close after 9 seconds and do not pause on hover or focus (`state/toasts.ts:20,29`).
  * "Run failed" has no Open action and drops the factory name when an error exists (`state/runs.ts:107-108`).
  * The approval toast has **Review**.
- **Fix:**
  * Keep error toasts until dismissed.
  * Always name the factory, and add **Open run**.

**N-18 · Cost and size words are not explained** · Low
- **Where:**
  * "1.9k in · 1.5k out" (seen), "$/MTok".
  * An unknown cost shows as "—" in the run header, "–" in Models and "not priced" on the Board, and nothing in History
    (`RunConsole.tsx:205-209`, `BoardTab.tsx:31`).
- **Fix:**
  * Use "sent / received".
  * Use one "Not priced" label that links to the provider's pricing.

### 1.3 Returning user: "what happened while I was away?"

**N-19 · The audit trail is written for developers** · Medium
- **Where:** `features/history/AuditTrail.tsx:51,54`, `auditDetails.ts:27-35`, `lib/format.ts:43-50`.
- **Problem:**
  * Raw event names: `step.finished`, `approval.resolved`.
  * Step paths: `loop#2/step`.
  * Times without a date, and dates without a year after 7 days.
- **Fix:**
  * Plain labels: "Step finished", "You approved".
  * Step titles instead of paths.
  * Full date and time.

**N-20 · Failed output can look as if it is still being written** · Low
- **Where:** `components/Markdown.tsx:40`. A code block that was never closed is drawn with a `▍` cursor. Seen on the failed
  "Bug triage" run: the output ends in `i▍`.
- **Fix:** Draw the cursor only while the step is live, as `StepOutput.tsx:63` already does.

---

## 2. Intermediate (comfortable with software, new to this tool)

### 2.1 New user: understanding the model and settings

**I-1 · Choosing a model: six levels and five names for "inherit"** · High
- **Where:**
  * "Default provider and model" / "App default" (`features/factories/DesignTab.tsx:82-84`)
  * "Settings / default" (`features/models/ModelStrategyCard.tsx:51`)
  * "Default" (Settings › Models)
  * "Factory default" (`BreakdownDialog.tsx:148`)
  * The resolution order has six levels (Settings › Models, seen).
  * The default provider can be set in two places: the provider editor's "Default provider" (a styled span that does nothing,
    `ProviderEditor.tsx:339`) and Settings › General.
- **Why it hurts:** An intermediate user can follow one level of inheritance. Six, with changing names, means they cannot
  predict which model or bill a step will use.
- **Fix:**
  * Use one word for "inherited" everywhere.
  * In every picker, show the resolved value: "Inherited: Claude Sonnet (from Settings › Models)".
  * Keep a single place to set the default.
  * The Design tab's "What each step will use" table is the right idea; link to it from every picker.

**I-2 · Unsaved provider edits are discarded without a word** · High
- **Where:** The editor is keyed by `${id}:${enabled}` (`ProvidersSection.tsx:170`).
- **Problem:**
  * The draft is lost if you flip a list switch, pick another provider, change Settings tab or press Ctrl+1…6.
  * A "New, not saved yet" custom provider disappears entirely.
  * The only warning is a faint "Unsaved changes".
  * Elsewhere in Settings, changes save on their own. Providers uses an explicit Save, and has two "Enabled" switches with
    different save behaviour (`ProvidersSection.tsx:151-160`, `ProviderEditor.tsx:350`).
- **Fix:**
  * Ask before discarding, and stop keying the editor on `enabled`.
  * Use one save model, with a visible "Saved" state, across Settings.

**I-3 · The keychain claim is shown even when keys are not in a keychain** · High
- **Where:** "Keys go straight to your OS keychain", "Key stored securely" (`ProviderEditor.tsx:147-150`), "Tokens stay in your
  keychain" (`IntegrationsSection.tsx:116,238`).
- **Problem:** These show whatever the backend is. On Linux without a keyring the backend is `basic-text`, which About reports
  (`AboutSection.tsx:11-15`). When storage is `unavailable`, Save fails with only a toast.
- **Why it hurts:** It is a security promise the app is not keeping at that moment, and AGENTS.md requires the weak-key warning
  to stay visible.
- **Fix:**
  * Read `appInfo.secretBackend` next to every key field and show the weak or unavailable callout there.
  * When storage is unavailable, disable Save and suggest a CLI provider.

**I-4 · A dollar budget limits nothing on a provider without prices** · High
- **Where:**
  * Settings › General "Daily budget (USD)" says "Estimated cost of all runs today" (`features/settings/GeneralSection.tsx:163`).
  * The fact that pricing is required is hidden in an InfoTip (`:160`).
  * The Claude API preset ships without prices (`src/shared/provider-presets.ts:8-23`).
- **Why it hurts:** A user who sets $5 believes spending is capped.
- **Fix:**
  * Show an inline warning listing enabled providers without prices, with a link to each.
  * Ask for prices, or offer defaults, when a key is first stored.
  * Suggest a token limit as a fallback.

**I-5 · Custom API providers start with local-server defaults** · Medium
- **Where:**
  * "Custom OpenAI-compatible API" starts at `http://localhost:11434/v1`, with no key required (`ProvidersSection.tsx:37`).
  * The Base URL field has no hint, and its placeholder `https://api.example.com/v1` is also used for the Anthropic kind,
    whose base URL has no `/v1` (`ProviderEditor.tsx:426-431`).
  * The model placeholder still says `claude-sonnet-4-5`.
- **Problem:** A hosted service then shows "Ready" with no key, and fails with 401.
- **Fix:**
  * Start with an empty, required URL and a key required.
  * Use hints and placeholders that match each kind, taken from the presets.
  * Allow entering the key while creating the provider.

### 2.2 Current user: authoring factories

**I-6 · Removing a step is instant and cannot be undone** · Critical (affects everyone)
- **Where:** `features/factories/StepsEditor.tsx:167,298` (verified). Autosave writes after 700 ms (`useFactoryDraft.ts:21`).
- **Problem:** One click on the trash icon deletes the step. For a Loop or Parallel step, everything inside it goes too. There is
  no confirmation and no undo.
- **Fix:**
  * Show an "Undo" toast backed by a draft history, with Ctrl+Z.
  * Confirm before removing a container, or a step whose prompt has been edited.

**I-7 · The Design tab hides the steps under six screens of settings** · High
- **Where:** `DesignTab.tsx:44-93` comes before the steps at `:95` (seen). The order is details, the model strategy with two
  tables, budget, commands, Claude CLI access, project file, skills, and only then **Steps**.
- **Why it hurts:**
  * The thing being built is last.
  * After "Blank factory" the user sees configuration, not a place to add a step.
  * Daily editing means scrolling past the same settings every time.
- **Fix:**
  * Put **Steps** first.
  * Move the factory-wide settings into a closed "Factory settings" section, or into their own tab.

**I-8 · Seven step kinds that look different but are the same call** · High
- **Where:** The Add step menu (`StepsEditor.tsx:137-142,183`): "Plan", "Generate", "Review", "Refine", "Test", "Document",
  "Custom", "Command", "Device", "Pull request", "Loop", "Parallel". There are no descriptions and no groups, although
  `KIND_META.description` exists.
- **Problem:** Changing the Kind select (`lib/steps.ts:139-146`, verified):
  * Moving away from Command, Device or Pull request drops their settings for good.
  * Moving between model kinds keeps the old prompt, so the change seems to do nothing but change the badge.
- **Fix:**
  * Group the menu: "Ask a model" (with a description for each kind), "Run something" (Command, Device, Pull request) and
    "Structure" (Loop, Parallel).
  * Warn before dropping a configuration.
  * Offer to swap in the new kind's default prompt when the old one is untouched.

**I-9 · The approval gate options "None / Before / After" don't say before or after what** · High
- **Where:** `StepsEditor.tsx:61-71,288,456-464`; the "Gate before" badge; `DeviceFields.tsx:356-361`.
- **Problem:** For Command and Device steps, "None" still asks for approval, so the label contradicts what happens.
- **Fix:**
  * Use "Don't pause", "Check the prompt first" and "Check the output after".
  * For Command and Device steps, show a fixed line, "Asks before running (commands are not trusted)", instead of offering None.

**I-10 · Project context fails silently** · High
- **Where:** `features/factories/newFactory.tsx:25` (`include: []`); `ContextTab.tsx:76-77`; `PatternList.tsx:17-20`
  (verified); `src/core/context/project-context.ts:123`.
- **Problem:**
  * New factories include no files, so `{{files}}` holds only the folder tree. Yet the Plan and Generate prompts promise
    "Project context".
  * The Include box suggests `src/**/*.ts, README.md, docs`, but the whole string is saved as one pattern that matches nothing,
    with no error.
  * The Context tab says "{{files}} is empty". The folder dialog says steps that read it "fail" (`lib/projectFolder.ts:51`).
- **Why it hurts:** The model ignores the user's code, and nothing on screen shows why.
- **Fix:**
  * Show an explicit state: "Nothing included: the model only sees the folder tree. Tick files on the right."
  * Split the Include box on commas, or show a single example.
  * Use one sentence about a missing folder in both places.

**I-11 · Loops: a vague stop rule, and the result hides why the loop ended** · High
- **Where:**
  * "Stop when output contains" defaults to "LGTM" (`lib/steps.ts:110`).
  * The engine checks every body step's output, after each full pass, as a plain substring.
  * The loop is marked succeeded whether the phrase matched or the limit was hit (`src/core/engine/engine.ts:878-888`, verified).
- **Problem:**
  * "not LGTM yet" stops the loop.
  * A review loop that never agreed looks the same as one that did: "Iteration 3 of 3", green.
- **Fix:**
  * Explain the rule: "any step in the loop, checked after each pass".
  * Default to a distinctive token such as `VERDICT: APPROVED`.
  * Record and show the reason: "Stopped: phrase found in iteration 2", or, as a warning, "Reached the limit (3) without the
    stop phrase".

**I-12 · Proposed files: the same file listed three times, "Apply all" unclear, no undo** · High
- **Where:** Seen on a run of "Plan, build and polish a feature".
  * Proposed files listed `src/lib/add-a-health-endpoint-th.ts` three times: under Implement, Refine · iteration 1 and Refine ·
    iteration 2.
  * The **Apply all** dialog said "Create" for all three.
  * The confirmation is not styled as dangerous, and focus lands on Apply (`ArtifactsPanel.tsx:221-229`, `ConfirmHost.tsx:18`).
- **Problem:**
  * Which version ends up on disk is implicit.
  * Overwrites are plain text.
  * Nothing checks for uncommitted local changes in those files.
  * There is no undo.
- **Fix:**
  * Show one row per path, with the latest version by default and the earlier ones behind "2 earlier versions".
  * Style overwrites as danger, and re-check before writing: "You have uncommitted changes in src/index.ts".
  * Keep a backup, and offer **Undo apply**.

**I-13 · "Run a factory on this" may not send the item at all** · High
- **Where:**
  * Work item detail: "The factory also receives the whole item through {{item}}." (`features/work/WorkDetail.tsx:72-76`; seen)
  * The item is sent only if a prompt in that factory contains `{{item}}` (`engine.ts:468`).
- **Problem:** Pick a factory without it, and the model works from the one-line task alone.
- **Fix:**
  * Mark the factories that read the item.
  * Warn: "This factory never reads the item. Only the task line is sent."

**I-14 · "Command access → Everything" is the riskiest setting with the least friction** · High
- **Where:** `features/factories/FactorySettings.tsx:171-186`, `CommandAccessEditor.tsx:55`.
- **Problem:**
  * "Trust commands" and "Also on CI and scheduled runs" ask before switching on. "Everything" does not.
  * Once the factory has its own setting, a second "Command access" control appears under the first.
- **Fix:**
  * Confirm "Everything" with the same risk text.
  * Use a single control.

**I-15 · The Kind, gate, skip and approval words change from screen to screen** · Medium
- **Where:**
  * Factory or workflow: "Import workflow", "Workflow exported", "Save this workflow" (`newFactory.tsx:115-144`,
    `factoryActions.ts:34`, `FactorySettings.tsx:214`, `commands.ts:45-50`).
  * Skip: "Skip this step", "Disabled", "skipped" (`StepsEditor.tsx:292,477`, `FlowGraph.tsx:86`).
  * Approval: "Needs approval", "awaiting approval", "Waiting for you", "Needs you", "Approval needed".
  * "Send to…" here, but "Publish" in the README.
  * Provider status: "Ready / No API key", "(needs a key)", "(disabled)", "not ready (missing key or command)".
- **Fix:** Agree one term per idea, following CONTEXT.md, and do one pass over the copy.

**I-16 · Workspace "A new branch" does not say your checkout will switch** · Medium
- **Where:** Context › "Where a run works" (`WorkspaceSection.tsx:13-22,70,97`); seen.
- **Problem:**
  * Nothing warns that your folder will move to another branch.
  * "worktree" is not explained.
  * Worktree mode with no folder set only shows muted text, then fails at run time.
- **Fix:**
  * Say what happens to your folder.
  * Explain worktree in one sentence.
  * Show the missing folder as a warning callout.

**I-17 · Schedule edits can vanish** · Medium
- **Where:** `ScheduleTab.tsx:52,59,196`.
- **Problem:**
  * An enabled but invalid schedule lives only in the form and is dropped when you switch tab.
  * While it is invalid, "Next run" says "Saving…".
  * The master switch lives in Settings › General.
- **Fix:**
  * Show "Not saved: fix the time / task".
  * Keep the form when switching tabs.
  * Show "Schedules are off in Settings" with a link when the master switch is off.

**I-18 · Number fields quietly change what you typed** · Medium
- **Where:** `components/Fields.tsx:134`.
  * Max iterations 50 becomes 10.
  * "Size limit (bytes)" rounds to multiples of 1024, so 100000 becomes 99328 (`ContextTab.tsx:79-80`).
- **Fix:**
  * Show a range error instead of clamping.
  * Take sizes in KB.

**I-19 · Outward-facing steps don't show enough** · Medium
- **Where:**
  * The commit panel never shows the target branch (`ArtifactsPanel.tsx:155-192`).
  * The pull-request plan lists files without their diffs (`PullRequestPlanView.tsx:29-45`).
  * The run header's **Send to…** sends only the last step's output, and advises editing an output that can no longer be
    edited (`publish.tsx:110,123-124`).
- **Fix:**
  * Show the branch, with a warning on the default branch.
  * Make each file in the plan expandable to its diff.
  * Rename the button **Send final output to…** and drop the impossible advice.

**I-20 · Small safety gaps in settings** · Medium
- **Where:**
  * **Remove** on an API key deletes it with no confirmation (`ProviderEditor.tsx:176`, verified). Removing a GitHub or Notion
    token does ask.
  * Removing the `.env*` ignore pattern, and **Reset to built-in defaults**, act at once (`ContextSection.tsx:38-50`).
- **Fix:** Confirm both, or offer undo.

**I-21 · Pickers list providers that cannot run without a warning** · Medium
- **Where:** `components/ProviderModelPicker.tsx:36,51`; `lib/modelStrategy.ts:52-58`.
- **Problem:** A step mapped to Claude API with no key looks fine until it fails.
- **Fix:** Reuse `providerStatusSuffix`, for example "(needs a key)", in every picker and in the "What each step will use" table.

### 2.3 Returning user

**I-22 · Re-run and Resume ignore your edits, and the budget advice is wrong** · High
- **Where:**
  * `src/core/engine/run-manager.ts:109-134` (verified): both start from the factory as it was when the run started.
  * The hint (`RunConsole.tsx:190-192`) says only "starts over … with the same task".
  * A budget failure advises: "Raise it on the Design tab, then resume." (`RunConsole.tsx:234`)
- **Problem:**
  * A user fixes a prompt, presses Re-run, and pays for the old prompt again.
  * After "Budget exceeded", raising the budget and resuming changes nothing, because Resume keeps the old budget. Reused
    steps also don't count toward it, so total spend can pass the limit unnoticed.
- **Fix:**
  * Label the buttons **Re-run this version** and **Resume this version**.
  * Add a primary **Run again with current design**.
  * Show "Factory changed since this run" when the two differ.
  * Correct the budget advice, and show the combined spend of a run and its resumes.

**I-23 · Failures stay "open" after you've dealt with them** · Medium
- **Where:**
  * Only the new run links back to the original (`RunConsole.tsx:195-201`).
  * The original failed run keeps its primary **Resume from failed step** and stays in the Board's Failed column.
  * Cancelled runs are filed under Done (`lib/board.ts:34-35`).
- **Fix:**
  * Show "Resumed as run X (Succeeded)" on the original, and calm its button.
  * Add a "Stopped" column, or put cancelled runs with Failed.

**I-24 · Permanent warnings teach people to ignore warnings** · Medium
- **Where:**
  * For API-only users, the enabled Claude CLI preset keeps "Claude CLI (CLI) — Needs attention" on Setup (`doctor.ts:62-71`).
  * "Default provider: none chosen" stays even after a successful setup (`doctor.ts:98-105`).
  * The tab badge uses cached results, and nothing re-checks after you store a key (`SettingsPage.tsx:18-19`).
- **Fix:**
  * When another provider is ready, show "Not installed" as information, not a warning.
  * Set the default automatically.
  * Re-run the doctor after provider changes.

**I-25 · No easy way to see a factory's or an item's earlier runs** · Medium
- **Where:**
  * The Run tab shows only the newest run (`RunTab.tsx:25-34,246-250`).
  * History's factory filter is not in the URL, so nothing can link to it.
  * Work item detail does not list earlier runs on that item (`WorkDetail.tsx:120-191`).
- **Why it hurts:** A returning user cannot tell that the pull request was already reviewed two days ago, and runs it again.
- **Fix:**
  * A "Previous runs" menu on the Run tab, linking to History already filtered.
  * Put the filter in the URL.
  * List runs whose origin is this item.

**I-26 · Save problems when leaving a factory are invisible** · Medium
- **Where:**
  * `useFactoryDraft.ts:56-60,95-108`: a save that fails after you leave the page shows nothing.
  * The "Save failed" reason is only in the Retry tooltip (`FactoryWorkspace.tsx:39-42`).
  * Duplicate, Save as template and Export in the header menu act on the last *saved* copy (`FactoryWorkspace.tsx:124-126`).
- **Fix:**
  * Show save errors as a toast and as text.
  * Save the draft before Duplicate, Save as template or Export.

---

## 3. Expert / power user

### 3.1 New user

**E-1 · No help menu and no way to move settings to another machine** · Medium
- **Where:**
  * There is no Help menu (`src/main/menu.ts:12-57`).
  * About shows the version, platform and data folder only.
  * Only factories and runs can be exported (`src/shared/api.ts:123-131`).
- **Fix:**
  * A Help menu with the guides and the shortcuts.
  * **Export / import settings (without secrets)**: providers, model mapping, limits, context ignores.

**E-2 · The CLI provider form is all advanced, but still misses what experts want** · Medium
- **Where:** `ProviderEditor.tsx:358-447`.
- **Problem:**
  * Every user sees "Executable name on your PATH…", "Arguments that allow editing", "Model flag" and "Prompt delivery".
  * A CLI cannot have a default model or suggested models; those fields exist only for API kinds.
- **Fix:**
  * Put the CLI internals behind a disclosure.
  * Add model fields for CLIs.

### 3.2 Current user: speed and control

**E-3 · Ctrl+Enter can start a second paid run** · High
- **Where:**
  * The global handler runs the factory whenever focus is not in a text field (`features/shell/useGlobalHotkeys.ts:40-44`,
    verified).
  * The task text stays in the box after a run starts (seen), and Run stays enabled during a run.
- **Problem:** An expert who presses Ctrl+Enter on the focused **Approve** button, expecting to approve, starts a second run with
  the same task.
- **Fix:**
  * Inside an approval panel, Ctrl+Enter approves.
  * Elsewhere, ignore it, or ask, while the shown run is active or waiting.

**E-4 · No keys for the actions that matter during a run** · Medium
- **Where:** The shortcuts sheet lists only "Run the open factory" for runs (`features/palette/ShortcutsDialog.tsx:37-43`).
- **Problem:**
  * Approve, reject, retry, cancel, resume, re-run and "next waiting step" have no keys.
  * j/k does not move between steps.
  * The "Waiting for you" callout has no link to the step, although `reveal()` exists (`RunConsole.tsx:70-79,238-246`).
  * The approval toast sat over the approval panel itself (seen).
- **Fix:**
  * Add shortcuts scoped to the focused run, and list them.
  * Add **Go to it** on the callout.
  * Keep toasts clear of the panel they point to.

**E-5 · Page shortcuts don't follow the sidebar** · Medium
- **Where:**
  * The sidebar order is Factories, Work, History, Templates, Memory, Settings.
  * The keys are Ctrl+1, **6**, 2, 3, 4, 5 (`features/palette/commands.ts:24-30`; seen in the palette).
  * The cheat sheet is hard-coded and misses Ctrl+Shift+I (import) and Ctrl+Shift+L (theme) from the app menu.
- **Fix:**
  * Number the keys in sidebar order.
  * Build the menu, palette and cheat sheet from one table.

**E-6 · The command palette can't find settings** · Medium
- **Where:** Seen. "api key" gives "No matches". "provider" gives only "Open settings", "Open setup checklist" and "Open model
  strategy settings". "budget" gives only a factory named "Budget demo" (`commands.ts:47-51`).
- **Problem:**
  * There is no "Add provider" or "Re-check setup".
  * "Run X" only opens the Run tab.
  * With no factories, the palette says `No matches for “”` (`CommandPalette.tsx:135`).
- **Fix:**
  * One command per Settings section, with keywords (api key, token, budget, pricing, skills, ignore).
  * Add the key actions.
  * Give the empty palette an honest message.

**E-7 · Step editing is slow and has a few traps** · Medium
- **Where:**
  * Steps can only be added at the end (`StepsEditor.tsx:121-126,183`).
  * Alt+↑/↓ moves one place at a time, and cannot move a step into or out of a loop or group.
  * The shortcut also fires inside text fields, so Alt+arrow in a prompt moves the whole step (`:245-257`).
  * Variable chips insert `{{steps.step_xxx.output}}`, which cannot be read in the prompt, and lint messages quote raw ids
    (`VariablesBar.tsx:34-48`, `lib/templateLint.ts:85,91`).
- **Fix:**
  * **Insert after** on each step, drag handles, and **Move to…**.
  * Ignore Alt+arrow inside fields.
  * Show step references by title.

**E-8 · CLI permission requests come one at a time** · Medium
- **Where:**
  * There is only Allow or Deny (`features/runs/ToolRequestPanel.tsx:84-92`).
  * Enter in the reason field sends Deny at once (`:80`).
  * The panel says "Neither stops the run." (`:48`)
- **Fix:**
  * **Allow this command for the rest of the run**, still checked against the pattern rules.
  * **Deny and stop run**.
  * No Enter-to-deny.

**E-9 · Long output is hard to work with** · Medium
- **Where:**
  * Output boxes are capped at 24–30rem (`runs.css:285-288,605-608`).
  * Auto-follow stops silently when you scroll up (`StepOutput.tsx:29-33,107-113`).
- **Fix:** Expand or full-screen, find in output, and a "↓ New output" pill while you are scrolled up.

**E-10 · "Cancel run" has no safety net** · Medium
- **Where:** `RunConsole.tsx:123-130`.
- **Problem:** It is one click on a long, paid run, and the in-flight step's work is lost even after resuming.
- **Fix:** Confirm once a run has cost money or passed a minute, or offer a short Undo.

**E-11 · Small breakages** · Medium
- **Where:**
  * The device screenshot's "Open at full size" is a `data:` link, which the window-open guard blocks (`DeviceOutput.tsx:40`,
    `src/main/index.ts:171-173`), so it does nothing.
  * The context file tree loads 4 levels deep. Deeper folders show an expand arrow but open empty (`FileTree.tsx:32,94`).
- **Fix:**
  * An in-app lightbox, or **Reveal in folder**.
  * Load folders when they are opened.

**E-12 · The factory list is built for a handful of factories** · Low
- **Where:**
  * Search covers name and description only (`FactoriesPage.tsx:164-168`).
  * There is no sort, filter or bulk export/delete.
  * The sidebar shows pinned factories plus the 5 most recent. Creating one silently pushed "Test and fix loop" out (seen).
- **Fix:**
  * Sort by last run or name, and filter by project.
  * Bulk actions.
  * A "More…" link in the sidebar list.

### 3.3 Returning user

**E-13 · History quietly stops at 200 runs, and the cost column is cut off** · Medium
- **Where:**
  * The list loads 200 runs and search returns 50 (`features/history/HistoryPage.tsx:118`, `useRunSearch.ts:15`), with no
    notice and no date filter.
  * At 984px the Duration / Tokens column clips the cost: "$0.28", "$0", "$" (seen).
- **Fix:**
  * "Load more" and "Showing the latest 200".
  * A date range filter.
  * Give cost its own column, or let the row wrap.

**E-14 · Work: one page, two jobs, and no deep links** · Low
- **Where:**
  * Work holds both the GitHub/Notion inbox and the run board. The sidebar badge for approvals sends you there.
  * The selected item is not in the URL, so reload or Back loses it (seen: the URL stayed `#/work`).
- **Why it hurts:** Someone with no integrations would not look under "Work" for runs waiting on them. A returning expert can't
  bookmark an item.
- **Fix:**
  * Call the board "Runs" (or move it next to History).
  * Put the selected item in the route.

---

## 4. Everyone: accessibility basics

**A-1 · Hints and switch descriptions are not read out** · Medium. `field__hint` has no id and there is no
`aria-describedby` (`components/Fields.tsx:29,54-63`). Fix: link them.

**A-2 · The file tree uses tree roles without tree keys** · Medium. There are no arrow keys and every row has two Tab stops
(`FileTree.tsx:58-100`). Fix: one moving Tab stop with arrow keys, or drop the tree roles.

**A-3 · Confirm dialogs announce only their title** · Low. The message is not the description (`ConfirmHost.tsx:10`,
`Modal.tsx:105`). Fix: pass it as `description`, or use `alertdialog`.

**A-4 · Broken labels on pattern lists** · Low. Ids are built from labels with spaces, such as "pl-Allowed commands"
(`PatternList.tsx:25,27`). Fix: `useId`.

**A-5 · Errors that exist only as toasts** · Medium. See N-17, for example "Could not save settings" (`state/theme.ts:77`).
Fix: show them inline as well.

Layout: at 720px the sidebar folds to icons and History drops columns cleanly (seen). The only layout defect I saw is the clipped
cost column in E-13.

---

## 5. What already works well

* **Previews before anything leaves.**
  * Publish shows destination, size, truncation and an @mention caution.
  * The command approval shows the literal command and folder.
  * The push confirmation names the repository and branch, and says nothing is forced.
  * The file preview is a real diff.
* **The project-folder dialog** names the steps that need a folder, says what fails without one, and previews exactly what the
  model will receive.
* **Resume and Re-run are explained inline**, and "Provider returned 529 … Try again in a moment" is actionable (seen).
* **Approvals are hard to miss:**
  * the window title shows "(1) Forgeloop";
  * Work gets a badge;
  * a toast with **Review** scrolls to the step (seen).
* **The Setup checklist** has a "Fix:" line per check and a Re-check button. The first-launch banner is driven by it.
* **Safety confirmations explain consequences and focus Cancel.** Imports always reset trust and schedules.
* **Keyboard groundwork:**
  * a skip link;
  * Ctrl+K;
  * tabs with arrow keys;
  * modal focus trap and focus restore;
  * `/`, `?` and `j`/`k` ignored while typing.
* **Every screen has loading, empty and error states with Retry**, and streaming output is batched once per frame.

---

## 6. Prioritized summary

### Highest impact

| # | Issue | IDs | Severity | Who |
| - | ----- | --- | -------- | --- |
| 1 | No guided path to a first successful run: key field last, conflicting readiness, no next step | N-1, N-2, N-3, N-4 | Critical | Novice, Intermediate |
| 2 | Removing a step can't be undone (containers take their children) | I-6 | Critical | Everyone |
| 3 | Proposed files: duplicated paths, unclear "Apply all", no undo, no uncommitted-change check, easy to miss | I-12, N-11 | High | Everyone |
| 4 | Re-run/Resume ignore your edits; "raise the budget, then resume" doesn't work | I-22 | High | Intermediate, Expert |
| 5 | Settings that silently do nothing: empty Include, comma patterns, unread memory and items, budgets without prices, loops at the limit | I-10, N-14, I-13, I-4, I-11 | High | Intermediate, Novice |
| 6 | Keychain promise shown when keys are in weak or no storage | I-3 | High | Everyone |
| 7 | Approval gate: raw text to review, Reject unexplained, gate labels unclear | N-12, I-9 | High | Novice, Intermediate |
| 8 | Steps buried under settings; step kinds unexplained; changing Kind loses settings | I-7, I-8 | High | Everyone |
| 9 | Ctrl+Enter starts a duplicate paid run | E-3 | High | Expert |
| 10 | Jargon and six names for the same things | N-8, I-1, I-15 | High | Novice, Intermediate |

### Quick wins (each well under a day)

1. Move "API key" to the top of the provider form for kinds that need one (N-2).
2. Add an action button to every Setup row, including **Enable Claude CLI**, and render the backticks (N-5).
3. Undo toast for **Remove step**, and confirmations for removing an API key and for "Command access → Everything" (I-6, I-20,
   I-14).
4. Correct the "Budget exceeded" advice text (I-22).
5. Split the Include/Exclude input on commas, or change its placeholder (I-10).
6. Show `KIND_META.description` and groups in **Add step**, and descriptions in **Add provider** (I-8, N-7).
7. On a loop result, show "stopped by phrase" or "reached the limit" (I-11).
8. **Go to it** on the "Waiting for you" callout, and **Open run** on the "Run failed" toast (E-4, N-17).
9. Number page shortcuts in sidebar order (E-5).
10. Palette commands for every Settings section, with keywords such as "api key" and "budget" (E-6).
11. Always show the ⋯ on factory cards (N-15).
12. Fix the clipped cost column in History (E-13), and the `▍` on failed output (N-20).
13. Show the secret-storage warning beside the key fields (I-3).
14. Make the README quick start use the real template name, and make template step counts match their bullets (N-10).

### Larger pieces worth planning

* **First-run flow.** Paste a key or pick a CLI, test it, set it as default, then create from a template and land on Run, all
  without leaving the Factories page (N-1 to N-4, N-9).
* **Review-first run results.**
  * A header summary ("4 files proposed").
  * One row per path with its earlier versions.
  * A rendered approval view.
  * Undo after apply.
  (N-11, N-12, I-12)
* **Copy and terminology pass.**
  * Align with CONTEXT.md, one word per idea.
  * Template syntax only in authoring screens.
  * One InfoTip for "token" and "provider".
  (N-8, I-1, I-15)
* **"Explain the outcome" signals** wherever a setting can quietly do nothing: memory, items, includes, budgets, loops, and runs
  that differ from the current design (row 5 of the table above, plus I-22).

---

## Notes on the mock (`npm run dev:ui`)

The mock shows a different first launch from the real app, which matters when reviewing UI with it:

* It names the built-in provider "Anthropic API" with `claude-*-4-5` models and filled-in prices. The shipped preset is
  "Claude API", with `claude-*-5-5` models and no prices (`src/shared/provider-presets.ts:8-23`).
* The mock shows Claude CLI disabled. The real preset is enabled.
* Runs succeed with no key stored.
* There is always sample data, so the true empty first launch (no factories, no runs) can't be seen.

A `?fresh=1` switch with no factories, no runs and real preset values would make first-run work reviewable.
