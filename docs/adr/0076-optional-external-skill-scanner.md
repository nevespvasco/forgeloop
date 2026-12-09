# ADR-0076: An optional installed skill scanner as a second opinion

* Status: Accepted
* Date: 2026-12-09

## Context

The built-in scan ([ADR-0074](0074-scanning-skill-content.md)) is offline and heuristic. Some people also run Cisco's open-source
`skill-scanner` (`pip install cisco-ai-skill-scanner`), which has more rules and an optional cloud analyzer (Cisco AI Defense,
`--use-aidefense`, key in `AI_DEFENSE_API_KEY`). It is a separate program and its cloud analyzer sends text off the machine, so it
cannot simply be part of the app.

## Decision

* **Off by default**, in Settings → Skills (`Settings.skillScanner`: `enabled`, `command`, `cloud`; machine-local, never exported).
  The user names the program (`skill-scanner` on PATH, or a path). The key, if any, lives in the secret store
  (`integration:skill-scanner`), is write-only and never appears in a status, an event or the renderer.
* **It runs only when the user presses "Deep scan"** on one skill in its review (`skills.deepScan`); never on import, listing or
  trust, and never in the background. One run at a time.
* **How it is run:** the skill's loaded text files are copied into a fresh `0700` folder (paths that could leave it are skipped);
  the program is started with `execFile` and an argument vector (`scan <folder> --format json`, plus `--use-aidefense` only when
  `cloud` is on), never a shell; the environment is the allow-listed `commandEnv()` plus, only with `cloud` on, the key; a 120-second
  limit and a 2 MB output cap; the folder is removed afterwards. The key never goes on the command line.
* **Its output is hostile.** The JSON is parsed with a schema (each finding checked on its own; bad ones dropped), severities mapped
  (`CRITICAL`/`HIGH` → high, `MEDIUM` → medium, the rest low), paths made relative and plain, text capped and shown with hidden characters
  made visible, at most 40 findings. A report is accepted even when the program exited non-zero (it may do so when it finds something);
  no report is an error that does not repeat the key.
* **The cloud analyzer is its own switch**, with a confirmation that says the skill's text is sent, and it needs the key. With it off,
  no key is put in the environment.
* **Hints only.** Findings are shown beside the built-in ones; they never change trust, policy or `trustMany`.

## Consequences

* Anyone who wants a second opinion has one without Forgeloop bundling a Python program or making network calls of its own: the only
  network use is the scanner's own, and only when the user turned the cloud analyzer on and pressed the button.
* The app trusts the program the user named, as it trusts a Claude CLI path; the staged copy and the environment limit what that program
  is handed, not what it does.
* Whether the scanner's offline analyzers make no network calls is the scanner's own matter (its docs list the cloud and OSV analyzers as
  the ones needing the network); the app does not enable them.
* Tested in `tests/skills-external-scan.test.ts` (fake program: flags, key in the environment only, missing program, bad output, timeout,
  scrubbed key, no shell, no path escape, cleanup), `tests/skills.test.ts`, `tests/api-contract.test.ts` and the e2e smoke.

## Alternatives considered

* *Bundling the scanner or calling its cloud API ourselves:* rejected; it would add a runtime and a network host to the allow-list.
* *Running it on every import:* rejected; heavy, and it could send text away without a press.
