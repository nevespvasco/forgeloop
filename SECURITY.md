# Security policy

## Reporting a vulnerability

Please report suspected vulnerabilities privately through GitHub's **Security → Report a vulnerability** on this
repository rather than in a public issue. Include the version, your OS, steps to reproduce and the impact you expect.
You should get an acknowledgement within a few days.

## Threat model in short

AI Factory runs on a developer's machine with that user's privileges. It treats **model output, imported factory
files, project contents and everything coming from the renderer as untrusted**.

| Risk | Mitigation |
| --- | --- |
| Model or imported file runs shell commands | Command steps are literal (never templated), pause for approval unless the factory is trusted, imports reset trust and schedules, the child gets an allow-listed environment ([ADR-0010](docs/adr/0010-command-steps-approval-and-trust.md)) |
| Model writes outside the project | Relative-path, realpath-inside-root and symlink checks; content re-derived from the stored run ([ADR-0009](docs/adr/0009-artifact-application-safety.md)) |
| Credential leakage | OS keychain via `safeStorage`, one blob per provider, never sent to the renderer, exports or logs ([ADR-0005](docs/adr/0005-credentials-in-os-keychain.md)) |
| Compromised renderer | Context isolation, sandbox, strict CSP, single typed IPC channel with own-property dispatch and sender check ([ADR-0004](docs/adr/0004-typed-ipc-and-electron-hardening.md)) |
| Hostile repository | `execFile` only, `fsmonitor` disabled, no external diff/textconv, literal pathspecs ([ADR-0014](docs/adr/0014-git-via-execfile-hardened.md)) |
| Issue, pull request or Notion text that tries to steer the model | It is data: rendered single pass, labelled as written by other people, and the shipped templates say never to follow instructions in it. It cannot run commands (approval gates) or write anywhere without a confirmed preview ([ADR-0016](docs/adr/0016-github-and-notion-integrations.md)) |
| Token sent to the wrong host | One validated API root per service (https; http only for loopback); same-origin redirects only; no credentials or query in the URL |
| Compromised renderer posting to GitHub or Notion | The body is re-derived from the stored run, a preview digest must match, refs are re-validated in core (no dot segments in repository paths), duplicate sends are refused |
| Over-broad GitHub token | *Test connection* warns about classic tokens and names broad scopes; the guidance recommends a fine-grained token with Issues and Pull requests only |
| Workflow file in a repository turning on commands | Project workflow files import like any import: commands untrusted, schedule off; folder reads/writes are confined and refuse symbolic links ([ADR-0018](docs/adr/0018-workflows-as-files-in-the-project.md)) |

## Known limits

* Commands are **not sandboxed**: an approved or trusted command can do anything the user can. Read before approving.
* On Linux without a keyring, `safeStorage` uses a weak fallback key; the app warns in Settings.
* macOS builds are unsigned unless the release was signed ([docs/releasing.md](docs/releasing.md)).
* The app contacts only the model endpoints you configure and, if you switch them on, the GitHub and Notion
  addresses you configure; CLI providers run the commands you configure.
* GitHub and Notion integrations were verified against local fake servers, not the real services. A comment you send is
  public to everyone who can see the pull request, and `@mentions` in model output do notify people: read the preview.
* Notion comments, database writes and background polling are not implemented.
