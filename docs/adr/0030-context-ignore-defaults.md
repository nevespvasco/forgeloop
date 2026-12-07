# ADR-0030: Context ignore defaults are user-editable, and credential files are defaults

* Status: Accepted
* Date: 2026-12-03

## Context

`{{files}}` and the file tree skipped a fixed list (dependency and build folders, lockfiles), hard-coded in
`core/context/project-context.ts`. Nobody could see it, and a user who wanted `vendor/` in a prompt had no way to say so.
The list also had a gap: credential files (`.env*`, `.npmrc`, private keys, `*.pem`) were not on it, so a broad include
pattern such as `**` sent them to the configured model. Model input is the one place a secret must never end up by accident.

## Decision

* The defaults live in one zod-free module, `shared/context-defaults.ts`, and are visible and editable in two places:
  an app-wide list in **Settings → Context** (add, remove, reset), and, per factory, chips on the Context tab that switch
  single entries off for that factory (`context.disabledDefaults`).
* `Settings.contextIgnore` is optional. Unset means the built-in list, so a user who never edited it gets the entries
  added by later versions; once edited, the list is theirs. Both fields are additive and bounded (200 patterns of 200
  characters).
* The built-in list now includes credential patterns (`.env`, `.env.*`, `.npmrc`, `.netrc`, `*.pem`, `*.key`, `*.p12`,
  `*.pfx`, `id_rsa*`, `id_ecdsa*`, `id_ed25519*`) with `!` exceptions for `.env.example`, `.env.sample` and `.env.template`.
* They can be switched off, because some people really do want one of those files in a prompt, but never silently:
  the Settings list and the Context tab show a warning while any credential pattern is off, and `ContextPreview.sensitive`
  names every included file whose name looks like a credential, which the inspector shows as an alert. That check is by file
  name and independent of the active list.
* Syntax is the factory `exclude`'s (`*`, `**`, `?`), matched against the relative path or the bare name, plus a trailing
  `/` for folders only and a leading `!` for an exception. An exception applies within its own list: a factory's `exclude`
  cannot re-enable a default; only `disabledDefaults` can.
* What did not come from this user's own UI never switches a credential pattern off: workflow imports, project flow files
  and custom templates drop those entries (`stripSecretDefaults`), as imports already reset `trustCommands`.
* A second, shorter list, `STANDARD_EXCLUDE` (minified output, source maps, logs, snapshots, build caches, licence texts), is not an ignore default: it
  is the starting **Exclude** of a new project, and an “Add standard files to exclude” button puts it back on any Exclude list.
  It is ordinary, editable content of that list, so removing an entry sticks.
* Binary file types stay a fixed rule in core; the Settings screen says so.
* The matcher (`shared/context-ignore.ts`) is shared, so the mock API used by `dev:ui` applies the same rules as the app.

## Consequences

* A model never receives a `.env` unless the user switched that default off for the factory (or the whole app) and
  included the file, and the UI says so while it is true.
* Upgrading changes behaviour for anyone who included such a file before: it is now skipped. That is the intent.
* A name-based list has false positives (`id_rsa.pub`, a `.key` file that is not secret) and false negatives (a secret in
  `config.json`). It reduces accidents; it is not a secret scanner, and the inspector remains the place to check.
* Tested in `tests/context.test.ts` (every built-in is honoured, switches, app list, exceptions), `tests/backend.test.ts`
  and `tests/custom-templates.test.ts` (imports and templates), `tests/renderer-context-defaults.test.ts`.

## Alternatives considered

* **Secrets always ignored, not removable.** Safest, but there is no way to include a deliberately shared `.env.test`
  fixture, and a rule that cannot be turned off is one people work around by copying the file.
* **A scanner for secret-looking content.** Slower, noisy, and a promise the app cannot keep.
* **Per-factory list only.** Every factory would repeat the same edits, and new entries in later versions would never arrive.
