# ADR-0137: A local code quality server, set up from the app

* Status: Accepted
* Date: 2026-12-16

## Context

Running a SonarQube Community server on this machine (Docker, loopback only) and letting a model fix what it finds works today
through scripts in `tools/quality/`, a token the user creates in a browser and a git-ignored properties file. That is a developer
recipe, not something a user of the app can follow. The scripts also are not in the packaged app.

## Decision

* **Nothing runs until a press.** There is no setting that switches it on and nothing in the background. "Set up" (Settings →
  Integrations → Code quality, in both apps) is the only thing that starts Docker, and "Analyse" the only thing that scans.
* **Its own server.** Container `forgeloop-quality-sonarqube`, volumes `forgeloop-quality-sonarqube-{data,extensions,logs}`, bound to
  `127.0.0.1:9002`. It never touches another container, volume or a server somebody else runs. "Stop" stops this container only.
* **The user never sees a login.** The first start has the server's default administrator; setup replaces that password with a random
  one and creates a token. The administrator password and the token live in the secret store (`integration:sonarqube-admin`,
  `integration:sonarqube`), are write-only and never reach the renderer, an event, an export or a log. If the server answers but the
  stored password does not fit (a volume from before, or a changed password), the state is `password-unknown`, explained in the UI;
  nothing is wiped.
* **Docker is the user's.** Docker is started as `execFile('docker', argv)`, never a shell, with the allow-listed environment. The
  image is pulled only on its own press, with its size stated first (about 1 GB). On Linux the app reads `vm.max_map_count` and, when
  it is too low, shows the one command to run; the app never uses `sudo`.
* **The token never travels on a command line.** The scanner gets it as `-e SONAR_TOKEN` with the value only in the child's
  environment. The scanner reaches the server with `--network host` on Linux and `host.docker.internal` elsewhere.
* **Network:** only `127.0.0.1:9002` (through `ApiHttp`, `http` is accepted for loopback), plus the two image downloads the user
  pressed for. This is added to the list of allowed network calls in AGENTS.md.
* **The answer is hostile.** Issues and gate conditions are parsed with a schema, scrubbed (`scrubSecrets`), made one line, capped
  (at most 40 issues, 200 characters) and given to the model as text only: never a command, never a template. Source text in a
  message is not trusted.
* **Unattended runs never start it.** Whatever uses the analysis refuses when the server is not ready; starting it stays a press.
* **The `quality` step** scans the project folder through `EngineHost.quality` and keeps the report as its output (plain text, the last
  line `QUALITY_CLEAN` when nothing is left, so a loop can stop on it). It is a leaf with its own kind: no model, no template, no
  command. It asks before it runs unless the factory trusts commands, like a command step, because it mounts the project folder in
  a container. With no server ready the step fails with the reason; it never starts one.

## Consequences

* A user with Docker gets a code quality loop by pressing one button, and a user without Docker is told exactly what is missing.
* The state is visible: `no-docker`, `image-missing`, `low-map-count`, `stopped`, `starting`, `password-unknown`, `ready`.
* Tested with a fake `docker` and a fake HTTP server (`tests/quality-sonarqube.test.ts`); never real Docker or the network.

## Alternatives considered

* *Asking the user for a token:* rejected; that is the problem this solves. A server or token of the user's own can be added later.
* *Bundling the scanner:* rejected; it is a Java program and a large download.
