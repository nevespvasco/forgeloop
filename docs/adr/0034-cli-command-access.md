# ADR-0034: The Claude CLI may run commands: levels, an ask-first list, and a private approval bridge

* Status: Accepted
* Date: 2026-12-03
* Updated: 2026-12-23 (a request is shown whole or refused, never cut)

## Context

[ADR-0031](0031-cli-providers-may-edit-the-project.md) lets a CLI provider edit files on runs a person started. The Claude
CLI runs as `claude -p --permission-mode acceptEdits`: it may edit, and **every shell command is refused**, because in
`-p` mode nobody is there to approve one. Steps that need to run `pnpm test`, `vitest` or `sed` end with "the shell
refused it". Users worked around it by hand, either by editing the provider's arguments or by writing a
`.claude/settings.local.json` in the project, and neither gave them a way to keep the dangerous commands behind a question.

Schedule and CI runs get no edit arguments at all ([ADR-0031](0031-cli-providers-may-edit-the-project.md),
[ADR-0022](0022-following-pull-request-checks-and-proposing-fixes.md)): nobody is watching, and CI runs read logs and pull
request text that other people can write.

## Decision

* **Three levels**, a `CommandAccess` of `{ level, allowed, ask }`: `edits` (today's behaviour, and the default), `allowed`
  (also run the commands listed in `allowed`), and `all` (run any command). `ask` is a list of command prefixes that
  **always wait for the user, at every level**. It ships with a starting set (`git push`, `rm -rf`, `sudo`, `curl`, `gh`,
  `npm publish`, …); the user edits, adds to, removes from or empties it, and an empty list asks about nothing.
* **Where it is set**: a default on the provider (`ProviderConfig.commandAccess`, Settings → Providers) that a factory
  overrides with its own (`Factory.commandAccess`, next to "Trust commands"). The factory's setting wins, in both
  directions. Neither is added to the shipped presets, so a user who never chose has `edits`.
* **Only the Claude CLI** (`isClaudeCli`: the `claude-cli` preset, or a command named `claude`) and only when it has `editArgs`.
  Codex and Gemini keep `editArgs`: their flags are unverified and an ask-first list could not be enforced on them.
* **How it is enforced**: the CLI's own permission rules, passed with `--settings`. `allow` rules come from the level
  (`Bash(<prefix>)` and `Bash(<prefix> *)` per entry, so `git push` covers `git push origin main` but not `git pushx`; or
  bare `Bash`, `WebFetch`, `WebSearch` at `all`), `ask` rules from the ask-first list. The CLI's own rule order puts
  `ask` over `allow`, so the ask-first list still wins at `all`. We do **not** use `bypassPermissions`, which would
  skip it. Entries are validated (one line, no parentheses, `*`, NUL; 200 characters; 100 entries) so a listed entry can
  never add rule syntax. We do not parse shell: the CLI already splits `a && b` and pipes when it matches.
* **Asking the user**: anything the rules do not settle (an ask-first command, and at `allowed` any command that is not
  listed) is not refused but sent to the app, through `--permission-prompt-tool mcp__forgeloop_approval__approve`. That
  tool is a tiny stdio MCP server, `out/main/approval-bridge.mjs`, started by the CLI through Electron's own binary with
  `ELECTRON_RUN_AS_NODE`. It decides nothing: it forwards the question over a **unix socket** to the app, waits, and hands
  the user's answer back. Anything that goes wrong answers **deny**.
  * One socket per model call, in a fresh `0700` folder, with a random token that every question must carry
    (constant-time compared); the MCP config that holds it is written `0600` in the same folder. The folder is removed when
    the call ends. Questions are answered one at a time, so a step has one open approval at once, which is what the run's
    gate bookkeeping assumes.
  * The script is a separate entry of the main build, self-contained (`node:*` imports only), `.mjs` so it stays an ES
    module outside the archive, and listed in `asarUnpack` because another process cannot read inside it.
  * A host without the script (tests, the in-browser mock) gives no bridge, and such a command is refused as before.
* **In the run**: a new gate kind, `command`. The step pauses (the run is "awaiting approval"), the step carries the
  request as `pendingCommand` (tool and text) so a reloaded window still shows it, and the decision is recorded in the
  audit trail with the command. **Allow** lets that call go ahead; **Deny** is told to the model, with the user's reason, and
  the step carries on without it. Denying does not stop the run. The CLI's time limit does not run while a question waits.
  Steps record `cliCommands` (`allowed` or `all`), shown next to "Edits files".
* **Shown whole or refused** (2026-12-23): the text of a request is never cut. It used to be cut at 2000 characters, so the end of a
  long command could not be read before approving it, and for ACP agents the ask-first list and "always allow" were compared with the
  cut, one-line text. Now the provider hands the engine's gate (`commandGate`) the text as it was sent, and:
  * the policy, the ask-first list and "always allow" work on that whole text. Line breaks separate commands, blanks between words are
    folded, a line continued with a backslash is read both joined and apart, and a control character never counts as part of an allowed command;
  * the person sees the same text, on its own lines, with control, bidirectional and zero-width characters replaced by a visible mark
    (`shownAskText`). An editor connected over ACP ([ADR-0057](0057-forgeloop-as-an-acp-agent.md)) gets the whole command too;
  * a command, or a call of a tool nobody knows, over `MAX_ASK_TEXT` (20,000 characters) is **refused without asking**, at every level that
    asks the app, attended or not, and the model is told to split it. The audit trail records `ask.too-long`. Any other call is still settled
    by its kind (a large file edit), and refused only where a person would have had to read it.
* **Schedule and CI runs** keep proposing only, unless the factory turns on **"Also on CI and scheduled runs"**
  (`unattendedCommandAccess`, off by default, behind a confirmation that names the risk). Then they get exactly what an
  attended run gets: edits and the same level. The switch does nothing at the `edits` level and is not offered there: it is
  about commands, and it never lets an unattended run edit files on its own. Questions on the ask-first list still wait for
  the user, so an unattended run can sit at "awaiting approval" until someone answers or cancels it, the same as a command
  step that is not trusted.
* **Imports and shared files**: `commandAccess` and `unattendedCommandAccess` are never exported and never written to a
  committed `.flow.json`; an import always starts at `edits` with the default ask-first list and the opt-in off, whatever
  the provider's default says. Like trust ([ADR-0010](0010-command-steps-approval-and-trust.md)), what runs on this machine
  is the owner's local decision.

## Consequences

* **The ask-first list is a safety net, not a boundary.** A prefix does not catch `sh -c "git push"`, a script that pushes,
  or a command assembled from variables. At `all` the model runs as the user.
* **The CLI child still gets the full environment** (`childEnv`), unlike command steps ([ADR-0010](0010-command-steps-approval-and-trust.md)).
  With command access the model can read what that environment holds. This was already reachable through the tool's own
  edit and read tools, but a shell makes it easy. This ADR does not change it; narrowing it is a separate decision.
* With the CLI's own permission rules in front of it, the app's diff-and-confirm step and its path checks do not apply to
  what the tool does, as for edits in ADR-0031. The Git panel and `{{diff}}` show what changed.
* Reverses one line of [CONTEXT.md](../../CONTEXT.md) ("model tool-calling/MCP" as a non-goal) only in a narrow way: Forgeloop
  is still not an MCP client. It ships one internal MCP server, for one tool, to carry a permission question back to the user.
* **Verified against `claude --help` 2.1.332 and an in-repo fake CLI; not yet against a real run.** The rule syntax
  (`Bash(prefix *)`), the order of `ask` over `allow`, and the shape of the permission tool's reply
  (`{"behavior":"allow","updatedInput":…}` or `{"behavior":"deny","message":…}`) come from the CLI's documentation. They need
  a manual run on a real `claude` whenever the CLI changes. The bridge itself is tested end to end with the real script.
* Tested in `tests/command-access.test.ts` (rules, flags, the CLI provider with a fake CLI that asks through the bridge, the
  time limit), `tests/approval-bridge.test.ts` (MCP messages, the socket server, the real script end to end),
  `tests/engine-command-access.test.ts` (who gets what, the command gate, a denial that does not stop the step, cancelling),
  `tests/command-access-contract.test.ts` (schema, import/export/flow file, the provider default) and
  `tests/command-suggestions.test.ts`.

## Alternatives considered

* **A permission flag per level and nothing else** (`--allowedTools`, or `bypassPermissions` for "everything"): simple, but
  `bypassPermissions` skips the ask-first list, which is the one thing the user asked to keep.
* **Writing `.claude/settings.local.json` in the project**: works without a bridge, but writes into the user's repository, can
  be committed by mistake, and does nothing to ask the user a question.
* **Refusing what is not allowed** (no bridge): safe and simple, but a model that needs one more command stops the whole step;
  the question is what makes `allowed` usable.
* **Opening the gate from the renderer or over HTTP**: a local port is reachable by other processes. A unix socket in a `0700`
  folder with a token is not.
* **Cutting a long request and warning about it**: the person can still approve what they were not shown. **No limit**: megabytes of
  text in the run's records and on the screen, which nobody reads. Few real commands come near 20,000 characters.
* **One setting only, on the provider**: cannot say "this factory may, that one may not". **One setting only, on the factory**:
  every new factory starts from nothing. Both were asked for, and the override order is the same as for models.
