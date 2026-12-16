# Local quality checks

Two free ways to run static analysis on this repository, both on this machine. Each one writes a short plain-text report that a
person or a fix step can read, and each one comes with a workflow in `.factory/flows/` that loops: check, let a model fix, check again.

These tools live in their own folder, with their own `package.json`, because the app builds with TypeScript 7, whose package no
longer has the compiler API that the ESLint parser needs. Here the parser gets TypeScript 5. They are not part of `npm run check`:
the first run reports more than a thousand findings, most of them style.

## 1. SonarJS rules and duplicates (no server)

```bash
npm run quality:install     # once
npm run quality:changed     # files changed against main
npm run quality             # the whole of src/
```

The rules are the ones SonarQube uses for JavaScript and TypeScript (`eslint-plugin-sonarjs`, recommended set), plus jscpd for
duplicated blocks across files. Exit code 0 and a last line `QUALITY_LOCAL_CLEAN` mean nothing was found.

Workflow: **Quality loop (SonarJS rules + duplicates)**. It checks the files changed against main, lets a model fix them (at most
about 15 per pass, no disable comments), up to 3 passes, then runs `npm run check`.

## 2. SonarQube Community on this machine (Docker)

This adds what only the server has: the quality gate, "new code", history and the dashboard, security hotspots, and the other
languages. It has its own container (`forgeloop-sonarqube`) on `127.0.0.1:9001`, so a SonarQube another project runs on 9000 is left alone.

Once:

1. `npm run sonar:up`. This downloads `sonarqube:community` the first time (about 1 GB) and starts it. On Linux, if it does not come
   up and `docker logs forgeloop-sonarqube` mentions `vm.max_map_count`, run `sudo sysctl -w vm.max_map_count=524288`.
2. Open http://127.0.0.1:9001, sign in as `admin` / `admin` and choose a new password.
3. **My Account → Security → Generate Tokens**: generate a token.
4. `cp tools/quality/sonar-project.local.properties.example sonar-project.local.properties && chmod 600 sonar-project.local.properties`,
   then paste the token into it. The file is git-ignored. Never put the token in a command step or a flow file.

Then:

```bash
npm run sonar:scan      # tests with coverage (vitest, coverage/lcov.info), then the analysis, then the gate and the open issues
npm run sonar:scan -- --no-coverage   # skip the tests and reuse the last coverage report
npm run sonar:down      # stop the server; its data stays in Docker volumes
```

The scan reads the committed `sonar-project.properties` (sources, tests, exclusions) and only changes where it sends the
results: the local server and the project key `forgeloop-local`. CI keeps using SonarCloud as before.

Workflow: **SonarQube local loop**. It starts the server, analyses the repository, lets a model fix the open issues, up to 3
passes, then runs `npm run check`.

## In the app

Open the project, then the workflows in `.factory/flows` (the project's workflow files), and import the one you want. Command steps
ask before they run, as any imported workflow does.
