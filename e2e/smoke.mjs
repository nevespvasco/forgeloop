// End-to-end smoke test: launches the built app in Electron against a fake OpenAI-compatible
// model server and drives the real UI. Run with `npm run e2e` (needs a display or xvfb-run).
import { createServer } from 'node:http'
import { existsSync } from 'node:fs'
import { mkdtemp, mkdir, realpath, writeFile, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { _electron as electron } from 'playwright-core'

// The git binary, found once on PATH, so the helpers below run a file path rather than a command name.
const gitBin = (process.env.PATH ?? '').split(delimiter).map((dir) => join(dir, 'git')).find((file) => existsSync(file)) ?? 'git'
const shots = process.env.E2E_SHOTS
const log = (m) => console.log(`• ${m}`)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

let modelCalls = 0
const systems = []
const editPrompts = []
const modelsAsked = []
const model = createServer((req, res) => {
  // Model discovery (ADR-0040): a listing request is not a model call.
  if (req.method === 'GET' && req.url === '/v1/models') {
    res.setHeader('content-type', 'application/json')
    return res.end(JSON.stringify({ data: [{ id: 'fake' }, { id: 'fake-large' }] }))
  }
  modelCalls++
  let body = ''
  req.on('data', (c) => (body += c))
  req.on('end', () => {
    const parsed = JSON.parse(body)
    const messages = parsed.messages
    modelsAsked.push(parsed.model)
    const system = messages.find((m) => m.role === 'system')?.content ?? ''
    systems.push(system)
    const last = messages.at(-1).content
    // "Suggest tiers" (ADR-0037): rate every step id it was given as fast, plus one id it was never asked about.
    const rated = system.startsWith('You rate how hard')
      ? JSON.stringify([...[...last.matchAll(/^id: (\S+)$/gm)].map((m) => ({ id: m[1], tier: 'fast', why: 'e2e rating' })), { id: 'not-asked', tier: 'strong' }])
      : undefined
    // "Propose a setup" (ADR-0043): a name, a strategy, two steps and one skill that exists plus one that does not.
    const setup = system.startsWith('You set up a multi-step workflow')
      ? JSON.stringify({
          name: 'E2E setup',
          description: 'Proposed from the task.',
          modelStrategy: 'single',
          steps: [
            { title: 'Plan it', kind: 'plan', prompt: 'Plan {{input}}', gate: 'after', tier: 'strong', ref: 'plan', remember: true, skills: ['not-installed'] },
            { title: 'Build it', kind: 'generate', prompt: 'Build {{previous}}', tier: 'balanced', when: { ref: 'plan', op: 'not-contains', value: 'nothing to do' } },
            { title: 'Check it', kind: 'test', prompt: 'Test {{previous}}', when: { ref: 'ghost', op: 'contains', value: 'x' } }
          ],
          skills: ['not-installed']
        })
      : undefined
    // Editing one place of a flow (ADR-0078): one new step; the prompt is kept so the test can check what the model was shown.
    if (system.startsWith('You change a multi-step workflow')) editPrompts.push(last)
    const edit = system.startsWith('You change a multi-step workflow')
      ? JSON.stringify({ steps: [{ title: 'Review it', kind: 'review', prompt: 'Review {{previous}}', gate: 'none', tier: 'balanced', why: 'Catches mistakes.', when: { ref: 's1', op: 'contains', value: 'risky' } }] })
      : undefined
    // Questions (ADR-0061): a step that may ask gets one `questions` block, then plain text once the answer is in.
    const asking = system.includes('whose info string is `questions`') && last.includes('ask-me')
    const questions = asking && !last.includes('Reviewer feedback')
      ? 'Before I build it:\n```questions\n[{"id":"q1","question":"Which storage?","options":["Memory","SQLite"],"recommended":1},{"id":"q2","question":"Which SQLite driver?","options":["a","b"],"when":{"q1":[1]}},{"id":"q3","question":"How much memory?","options":["small","large"],"when":{"q1":[0]}}]\n```'
      : asking
        ? `Settled: ${last.includes('Answer: SQLite') ? 'sqlite' : 'other'}`
        : undefined
    // The manager (ADR-0119): a step the model refuses until the fix text is in its prompt, and the diagnosis it is asked for.
    if (last.includes('e2e-stubborn') && !last.includes('Retry-After') && !system.includes('diagnose why one step')) {
      res.writeHead(400)
      return res.end(JSON.stringify({ error: { message: 'The model refused this request' } }))
    }
    const managed = system.includes('diagnose why one step')
      ? JSON.stringify({ diagnosis: 'The step was refused because its answer format was not stated.', cause: 'step-prompt', action: 'fix-and-retry', fixInstructions: 'Answer in one line and mention Retry-After.' })
      : undefined
    const text = managed ?? questions ?? rated ?? setup ?? edit ?? (last.includes('Write a pull request') ? 'PR: adds greeting' : '```ts file=src/greet.ts\nexport const greet = () => "hi"\n```')
    res.writeHead(200)
    res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: text.slice(0, 10) } }] })}\n\n`)
    setTimeout(() => {
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: text.slice(10) } }] })}\n\n`)
      res.end('data: [DONE]\n\n')
    }, 150)
  })
})
await new Promise((r) => model.listen(0, '127.0.0.1', r))
const modelUrl = `http://127.0.0.1:${model.address().port}/v1`

// realpath: on macOS tmpdir() is under the /var symlink, while the app reports the resolved /private/var path.
const userData = await realpath(await mkdtemp(join(tmpdir(), 'aif-e2e-')))
const project = await mkdtemp(join(tmpdir(), 'aif-e2e-proj-'))
await mkdir(join(project, 'src'))
await writeFile(join(project, 'src/index.ts'), 'export const x = 1\n')

// Opening a pull request (6i) pushes over ssh, the only transport besides https that the app allows. A stand-in `ssh`
// hands the push to a local bare repository, so the real push code runs without a network.
const prRoot = await mkdtemp(join(tmpdir(), 'aif-e2e-pr-'))
const prBare = join(prRoot, 'acme', 'api.git')
await mkdir(prBare, { recursive: true })
execFileSync(gitBin, ['init', '-q', '--bare', '-b', 'main'], { cwd: prBare })
await mkdir(join(prRoot, 'bin'))
const fakeSsh = join(prRoot, 'bin', 'ssh')
await writeFile(fakeSsh, `#!/bin/sh\nfor last; do :; done\nexec sh -c "$(printf '%s' "$last" | sed "s#'/acme/api.git'#'${prBare}'#")"\n`, { mode: 0o755 })

// E2E_EXECUTABLE points at a packaged app (e.g. release/linux-unpacked/forgeloop) to test the real bundle.
const packaged = process.env.E2E_EXECUTABLE
const app = await electron.launch({
  ...(packaged ? { executablePath: packaged } : {}),
  args: [...(packaged ? [] : ['.']), `--user-data-dir=${userData}`, '--no-sandbox'],
  cwd: process.cwd(),
  // No test reaches the release feed (ADR-0038): the packaged app would otherwise check GitHub after launch.
  env: { ...process.env, GIT_SSH_COMMAND: fakeSsh, FORGELOOP_DISABLE_UPDATES: '1' }
})
// The question about unsaved edits is a native dialog: it is answered here, and counted. "Discard changes" unless a check says otherwise.
await app.evaluate(({ dialog }) => {
  globalThis.leave = { asked: [], response: 0 }
  dialog.showMessageBox = async (...args) => {
    globalThis.leave.asked.push(args.at(-1))
    return { response: globalThis.leave.response, checkboxChecked: false }
  }
})
const page = await app.firstWindow()
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
page.on('console', (m) => m.type() === 'error' && errors.push(m.text() + ' @ ' + JSON.stringify(m.location())))
await page.waitForLoadState('domcontentloaded')
await page.setViewportSize({ width: 1280, height: 800 }).catch(() => {})
const shot = async (name) => shots && (await page.screenshot({ path: join(shots, `${name}.png`) }))

try {
  // 1. The bridge is real, not the mock.
  const info = await page.evaluate(() => window.factory.app.info())
  log(`app ${info.version} on ${info.platform}, secrets: ${info.secretBackend}`)
  if (!info.dataDir.startsWith(userData)) throw new Error('not using the isolated data dir')
  // "Start over" must cross the bridge. It is not called here: it would restart the app under the test.
  if ((await page.evaluate(() => typeof window.factory.app.resetAll)) !== 'function') throw new Error('app.resetAll is not on the bridge')
  const update = await page.evaluate(() => window.factory.updates.status())
  if (update.mode !== 'unsupported' || update.currentVersion !== info.version || update.state.kind !== 'idle') throw new Error(`unexpected update status: ${JSON.stringify(update)}`)
  if ((await page.evaluate(() => window.factory.updates.check())).state.kind !== 'idle') throw new Error('a disabled updater checked anyway')
  log('updates: switched off for tests, no check made')
  // The switch to the other app (ADR-0111): on the page, and with no Autopilot installed in the test environment, in its "not installed" state.
  if ((await page.evaluate(() => window.factory.app.sibling())).name !== 'Forgeloop Autopilot') throw new Error('app.sibling is not on the bridge')
  await page.getByRole('button', { name: /Forgeloop Autopilot is not installed|Open Forgeloop Autopilot/ }).first().waitFor({ timeout: 10_000 })
  log('sibling: the switch to the other app is on the page')
  await shot('01-home')

  // 2. Configure the local provider through the real API, then use the real UI.
  const providers = await page.evaluate(() => window.factory.providers.list())
  const ollama = providers.find((p) => p.id === 'ollama')
  await page.evaluate((p) => window.factory.providers.save(p), { ...ollama, enabled: true, baseUrl: modelUrl, defaultModel: 'fake' })
  const claude = providers.find((p) => p.id === 'claude-cli')
  await page.evaluate((p) => window.factory.providers.save(p), { ...claude, enabled: false })
  const test = await page.evaluate(() => window.factory.providers.test('ollama'))
  if (!test.ok) throw new Error(`provider test failed: ${test.message}`)
  log(`provider test ok (${test.latencyMs}ms)`)
  const listed = await page.evaluate(() => window.factory.providers.listModels('ollama'))
  if (!listed.ok || listed.source !== 'remote' || listed.models.join() !== 'fake,fake-large') throw new Error(`model discovery failed: ${JSON.stringify(listed)}`)
  log('model discovery: the local server was asked, no key needed')

  // Every factory belongs to a project (ADR-0046), which decides the folder and the files the model sees.
  const mainProject = await page.evaluate((p) => window.factory.projects.createFromFolder(p), project)
  await page.evaluate((p) => window.factory.projects.save(p), { ...mainProject, context: { ...mainProject.context, include: ['src'] } })
  const factory = await page.evaluate((id) => window.factory.factories.createFromTemplate('pr-description', 'E2E factory', id), mainProject.id)
  const f2 = { ...factory, providerId: 'ollama',
    steps: [{ ...factory.steps[0], id: 'gen', kind: 'generate', title: 'Generate', prompt: 'Make code for {{input}}\n{{files}}' }, { ...factory.steps[0], id: 'pr', title: 'PR', prompt: 'Write a pull request for {{steps.gen.output}}' }] }
  await page.evaluate((f) => window.factory.factories.save(f), f2)
  // Recent folders (ADR-0041): making a project from a folder remembers it, and the settings file keeps it off exports.
  const recents = (await page.evaluate(() => window.factory.settings.get())).recentProjects ?? []
  if (recents[0]?.path !== project) throw new Error(`recent project folders: ${JSON.stringify(recents)}`)
  log('recent project folders: the folder of a new project is remembered')

  // The app opens on Home (ADR-0087): open the list of factories, whose card is the first match.
  await page.evaluate(() => (location.hash = '#/factories'))
  await page.reload()
  await page.waitForLoadState('domcontentloaded')
  await page.getByText('E2E factory').first().click()
  await sleep(300)
  await shot('02-factory')
  // The setup is a path of tabs (ADR-0041, ADR-0043); Safety and budget and the Schedule moved into the settings drawer.
  for (const name of ['Task', 'Steps', 'Models', 'Skills', 'Settings']) await page.getByRole('tab', { name, exact: true }).waitFor({ timeout: 5000 })
  if ((await page.getByRole('tab', { name: /^(Basics|Project|Design|Context|Setup|Run|Model strategy|Safety and budget|Schedule)$/ }).count()) !== 0) throw new Error('a retired tab is still there: name, description and project are settled when a factory is created (ADR-0046)')
  await page.getByRole('tab', { name: 'Task', exact: true }).click()
  if ((await page.locator('#workspace-panel-task').getByRole('heading', { name: /^Project/ }).count()) !== 0) throw new Error('the setup must not show the project (ADR-0046)')
  await page.getByRole('button', { name: /(Set up|Add steps) with AI/ }).waitFor({ timeout: 5000 })
  if ((await page.getByText('Provider for this run').count()) !== 0) throw new Error('the Task tab must not offer a provider for this run (ADR-0047)')
  // Names are unique per project and can be changed (ADR-0047).
  const second = await page.evaluate((id) => window.factory.factories.createFromTemplate('pr-description', 'E2E second', id), mainProject.id)
  const clash = await page.evaluate((f) => window.factory.factories.save({ ...f, name: ' e2e FACTORY ' }).then(() => 'saved', (e) => String(e.message ?? e)), second)
  if (!/already exists in this project/.test(clash)) throw new Error(`a duplicate name was not refused: ${clash}`)
  // The page learns about a factory made behind its back when it loads the list again.
  await page.reload()
  await page.waitForLoadState('domcontentloaded')
  await page.getByRole('button', { name: 'Rename factory' }).waitFor({ timeout: 5000 })
  await page.getByRole('button', { name: 'Rename factory' }).click()
  await page.getByRole('textbox', { name: 'Name' }).fill('e2e SECOND')
  await page.getByText('A factory with this name already exists in this project.').waitFor({ timeout: 5000 })
  await page.getByRole('textbox', { name: 'Name' }).fill('E2E renamed')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await page.getByRole('heading', { name: 'E2E renamed' }).waitFor({ timeout: 5000 })
  await page.evaluate((f) => window.factory.factories.delete(f.id), second)
  log('names: a duplicate is refused, the header renames, the task tab has no per-run provider')
  // Limits, permissions and schedule are on one visible tab, not behind a menu (ADR-0177), and an old address of theirs still lands there.
  await page.getByRole('tab', { name: 'Settings', exact: true }).click()
  await page.getByText('Max cost (USD)').first().waitFor({ timeout: 5000 })
  await page.getByText('Trust commands').first().waitFor({ timeout: 5000 })
  await page.getByText(/^Schedule/).first().waitFor({ timeout: 5000 })
  await page.evaluate(() => (location.hash = location.hash.replace(/\/settings.*$/, '/safety')))
  await page.waitForFunction(() => document.querySelector('[role="tab"][aria-selected="true"]')?.textContent?.startsWith('Settings'), undefined, { timeout: 5000 })
  await page.getByText('Where a run works').first().waitFor({ state: 'detached', timeout: 5000 })
  await page.getByRole('tab', { name: 'Task', exact: true }).click()
  await page.getByText('Max cost (USD)').first().waitFor({ state: 'detached', timeout: 5000 })
  log('factory tabs: limits, permissions and schedule are on the Settings tab')

  // 3. Run from the UI.
  const box = page.locator('textarea').first()
  await box.fill('add a greeting')
  await box.press('Control+Enter')
  // A factory with no skills chosen asks once before its first run; answering "without" is remembered as `skills: []`.
  await page.getByRole('heading', { name: 'Use skills in this run?' }).waitFor({ timeout: 5000 })
  await page.getByRole('button', { name: 'Run without skills' }).click()
  await page.getByText('PR: adds greeting').first().waitFor({ timeout: 15000 })
  await sleep(300)
  await shot('03-run-finished')
  log('run finished and streamed output rendered')

  // 3b. The step list: one row per step, in order, finished, naming the model each used.
  const rows = await page.locator('.run-steps [data-step-id] > div > button').evaluateAll((found) => found.map((b) => ({ text: (b.textContent ?? '').replace(/\s+/g, ' '), height: Math.round(b.getBoundingClientRect().height) })))
  if (rows.length !== 2 || !rows[0]?.text.includes('Generate') || !rows[1]?.text.includes('PR') || !rows.every((r) => r.text.includes('Succeeded') && r.text.includes('· fake')))
    throw new Error(`step list: ${JSON.stringify(rows)}`)
  log('the step list shows every step with its status and model')

  // 3c. A step header is one line (title, badges and figures side by side) and the page does not scroll sideways.
  const sideways = await page.evaluate(() => { const m = document.querySelector('main'); return m ? m.scrollWidth - m.clientWidth : 0 })
  if (rows.some((r) => r.height > 40) || sideways > 1) throw new Error(`one-line rows: ${JSON.stringify({ rows, sideways })}`)
  log('step headers fit on one line and nothing scrolls sideways')

  // 4. Apply the proposed file through the UI, with its step open.
  const firstStep = page.locator('.run-steps [data-step-id] > div > button').first()
  await firstStep.click()
  await sleep(400)
  if ((await firstStep.getAttribute('aria-current')) !== 'true') throw new Error('a chosen step is not marked in the list')
  await page.getByRole('region', { name: 'Step', exact: true }).getByText('src/greet.ts').first().waitFor({ timeout: 5000 })
  await shot('03b-step-open')
  const backToSteps = page.getByRole('button', { name: 'Back', exact: true })
  if (await backToSteps.isVisible()) await backToSteps.click() // one pane at a time in a narrow window
  const apply = page.getByRole('button', { name: /apply/i }).first()
  await apply.click()
  const confirm = page.getByRole('button', { name: /^(apply|confirm|overwrite|create)/i }).last()
  await confirm.click().catch(() => {})
  await sleep(600)
  const written = await readFile(join(project, 'src/greet.ts'), 'utf8')
  if (!written.includes('greet')) throw new Error('artifact not written')
  log('artifact applied to project')
  await shot('04-applied')

  // 5. History records the run.
  const runs = await page.evaluate(() => window.factory.runs.list())
  if (runs.length !== 1 || runs[0].status !== 'succeeded') throw new Error(`unexpected runs ${JSON.stringify(runs)}`)
  await page.keyboard.press('Control+2')
  await sleep(400)
  await shot('05-history')
  await page.keyboard.press('Control+k')
  await sleep(300)
  await shot('06-palette')
  await page.keyboard.press('Escape')
  await page.keyboard.press('Control+5')
  await sleep(400)
  await shot('07-settings')

  // 6. Features added after the first release, exercised through the real engine and services.
  const api = (fn, ...args) => page.evaluate(([name, a]) => name.split('.').reduce((o, k) => o[k], window.factory)(...a), [fn, args])
  const waitFor = async (what, check, ms = 15000) => {
    const end = Date.now() + ms
    for (;;) {
      const value = await check()
      if (value) return value
      if (Date.now() > end) throw new Error(`timed out waiting for ${what}`)
      await sleep(100)
    }
  }
  const finish = (runId) =>
    waitFor(`run ${runId} to finish`, async () => {
      const r = await api('runs.get', runId)
      return r && !['running', 'awaiting-approval'].includes(r.status) ? r : null
    })
  const saveFactory = async (name, steps, extra = {}, projectId = mainProject.id) => {
    const made = await api('factories.createFromTemplate', 'pr-description', name, projectId)
    return api('factories.save', { ...made, providerId: 'ollama', steps, ...extra })
  }
  const llm = (id, prompt) => ({ ...f2.steps[0], id, title: id, kind: 'generate', prompt })

  // 6-ledger. A run that fails leaves one scrubbed record in the failure ledger over the bridge (ADR-0118), and a person can settle it.
  const idle = await saveFactory('E2E idle', [{ ...llm('idle', 'x'), disabled: true }])
  const failedStart = await api('runs.start', { factoryId: idle.id, input: 'will not run' })
  const failedRun = await finish(failedStart.runId)
  if (failedRun.status !== 'failed') throw new Error(`the idle run should fail, got ${failedRun.status}`)
  const ledger = await api('failures.list', { factoryId: idle.id })
  if (ledger.length !== 1 || ledger[0].runId !== failedRun.id || ledger[0].kind !== 'step-failed' || !/no enabled steps/.test(ledger[0].message)) throw new Error(`failure ledger: ${JSON.stringify(ledger)}`)
  if ((await api('failures.patterns')).length !== 0) throw new Error('one failure must not be a pattern')
  const settled = await api('failures.resolve', ledger[0].id, 'e2e: nothing to do')
  if (settled.resolution?.by !== 'person') throw new Error('failures.resolve did not close the record')
  await api('factories.delete', idle.id)
  log('failure ledger: a failed run is kept with its reason and can be settled')

  // 6-manager. The manager diagnoses a refused step without starting anything; a press resumes it with the fix as feedback, once.
  const stubborn = await saveFactory('E2E stubborn', [llm('stubborn', 'Do {{input}}')])
  const stubbornStart = await api('runs.start', { factoryId: stubborn.id, input: 'e2e-stubborn task' })
  const stubbornRun = await finish(stubbornStart.runId)
  if (stubbornRun.status !== 'failed') throw new Error(`the stubborn run should fail, got ${stubbornRun.status}`)
  const [stubbornFailure] = await api('failures.list', { factoryId: stubborn.id })
  if (!stubbornFailure || stubbornFailure.stepPath !== 'stubborn') throw new Error(`stubborn failure: ${JSON.stringify(stubbornFailure)}`)
  const diagnosed = await api('failures.diagnose', stubbornFailure.id)
  if (diagnosed.diagnosis?.action !== 'fix-and-retry' || !/Retry-After/.test(diagnosed.diagnosis.fixInstructions ?? '')) throw new Error(`diagnosis: ${JSON.stringify(diagnosed.diagnosis)}`)
  if ((await api('runs.list')).filter((r) => r.factoryId === stubborn.id).length !== 1) throw new Error('a diagnosis must not start a run')
  const fixed = await api('failures.applyFix', stubbornFailure.id)
  const fixedRun = await finish(fixed.runId)
  if (fixedRun.status !== 'succeeded' || fixedRun.resumedFrom !== stubbornRun.id) throw new Error(`the fix run: ${fixedRun.status}`)
  if (!(await api('failures.applyFix', stubbornFailure.id).then(() => false, (e) => /already tried/.test(String(e.message ?? e))))) throw new Error('a second fix was accepted')
  await api('factories.delete', stubborn.id)
  log('manager: diagnosed without starting anything, one press resumed the step with the fix, a second fix was refused')

  // 6a. Git through the API: the applied file shows up as a change and can be committed.
  const git = (...a) => execFileSync('git', a, { cwd: project, stdio: 'pipe' }) // NOSONAR: the test machine's git, in a temp project
  git('init', '-q')
  git('config', 'user.email', 'e2e@example.test')
  git('config', 'user.name', 'E2E')
  git('config', 'commit.gpgsign', 'false')
  const status = await api('git.status', project)
  if (!status.isRepo || !status.changes.some((c) => c.path === 'src/greet.ts')) throw new Error(`git status: ${JSON.stringify(status)}`)
  const commit = await api('git.commit', { projectPath: project, message: 'Add greeting', files: ['src/greet.ts'], runId: runs[0].id })
  const events = await api('runs.events', runs[0].id)
  if (!commit.sha || !events.some((e) => e.type === 'git.committed')) throw new Error('commit not recorded in the audit trail')
  const read = await api('project.readFile', project, 'src/greet.ts')
  if (!read.exists || !read.content.includes('greet')) throw new Error('readFile failed')
  log(`git status/commit/readFile ok (${commit.sha})`)

  // 6a''. Branches and pull over the bridge (ADR-0032): local refs only, and a remote that is not https or ssh is refused.
  const branches = await api('git.branches', project)
  if (!branches.isRepo || !branches.current || branches.remotes.length || branches.branches.length) throw new Error(`git.branches: ${JSON.stringify(branches)}`)
  const refuses = async (method, ...args) => {
    try {
      await api(method, ...args)
    } catch (error) {
      return String(error?.message ?? error)
    }
    throw new Error(`${method} should have been refused`)
  }
  if (!/not a git remote/.test(await refuses('git.fetch', project, 'origin'))) throw new Error('git.fetch accepted an unknown remote')
  if (!/valid remote name/.test(await refuses('git.pull', { projectPath: project, remote: '--upload-pack=x', branch: 'main' }))) throw new Error('git.pull accepted an option as the remote')
  git('remote', 'add', 'local', project)
  if (!/https or ssh only/.test(await refuses('git.fetch', project, 'local'))) throw new Error('git.fetch accepted a local path as a remote')
  git('remote', 'remove', 'local')
  log('git branches listed from local refs; fetch and pull refuse unknown and local remotes')

  // 6a'. Context ignore defaults (ADR-0030): credential files are skipped, a factory can switch that off, and the preview says so.
  await writeFile(join(project, '.env'), 'TOKEN=e2e-secret\n')
  await mkdir(join(project, 'vendor'), { recursive: true })
  await writeFile(join(project, 'vendor/lib.js'), 'vendored\n')
  try {
    const entry = (tree, name) => (tree.children ?? []).find((c) => c.name === name)
    const listed = await api('project.tree', project, 2)
    if (entry(listed, '.env')?.ignoredBy !== '.env' || entry(listed, 'vendor')?.ignoredBy !== 'vendor/') throw new Error('the tree does not mark ignored entries')
    if (entry(listed, 'vendor').children.length) throw new Error('an ignored folder was opened')
    const base = { include: ['**'], exclude: [], maxBytes: 60_000, includeTree: false }
    const hidden = await api('project.previewContext', project, base)
    if (hidden.files.includes('.env') || hidden.text.includes('e2e-secret') || hidden.sensitive) throw new Error(`a credential file reached the context: ${JSON.stringify(hidden.files)}`)
    const allowed = await api('project.previewContext', project, { ...base, disabledDefaults: ['.env', 'vendor/'] })
    if (!allowed.files.includes('.env') || !allowed.files.includes('vendor/lib.js') || !allowed.sensitive?.includes('.env')) throw new Error(`switching defaults off failed: ${JSON.stringify(allowed)}`)
    if (entry(await api('project.tree', project, 2, { disabledDefaults: ['vendor/'] }), 'vendor')?.ignoredBy) throw new Error('the tree ignores the factory switch')
    // Search covers the whole folder under the same rules, by plain text or glob.
    if ((await api('project.search', project, 'lib')).matches.length) throw new Error('search found an ignored file')
    const viaSwitch = await api('project.search', project, 'lib', { disabledDefaults: ['vendor/'] })
    if (!viaSwitch.matches.some((m) => m.path === 'vendor/lib.js')) throw new Error(`search ignores the factory switch: ${JSON.stringify(viaSwitch)}`)
    const globbed = await api('project.search', project, '*.ts')
    if (!globbed.matches.some((m) => m.path === 'src/greet.ts')) throw new Error(`glob search failed: ${JSON.stringify(globbed)}`)
    await api('settings.set', { contextIgnore: ['vendor/'] })
    const custom = await api('project.previewContext', project, base)
    if (custom.files.includes('vendor/lib.js') || !custom.files.includes('.env')) throw new Error('the app-wide list is not applied')
    await api('settings.set', { contextIgnore: undefined })
    if ((await api('settings.get')).contextIgnore !== undefined) throw new Error('reset to the built-in list failed')
    log('context ignore defaults: credentials skipped, factory switch, app-wide list, reset; tree marks ignored entries and search finds files')
  } finally {
    await rm(join(project, '.env'), { force: true })
    await rm(join(project, 'vendor'), { recursive: true, force: true })
  }

  // 6b. Search finds the finished run.
  const hits = await api('runs.search', 'greeting')
  if (!hits.length) throw new Error('search found nothing')
  log(`search ok (${hits.length} hits)`)

  // 6c. Command steps stop at an approval gate; allowFailure keeps the exit code in the output.
  const cmd = await saveFactory('E2E command', [
    llm('gen', 'Make code for {{input}}'),
    { ...llm('t', ''), title: 'Tests', kind: 'command', command: 'echo from-the-shell && exit 3', allowFailure: true },
    llm('after', 'Summarise {{steps.t.output}}')
  ])
  const callsBefore = modelCalls
  const { runId: cmdRun } = await api('runs.start', { factoryId: cmd.id, input: 'x' })
  await waitFor('command approval', async () => (await api('runs.get', cmdRun))?.status === 'awaiting-approval')
  const pending = (await api('runs.get', cmdRun)).stepRuns.find((s) => s.status === 'awaiting-approval')
  if (pending.kind !== 'command' || pending.command !== 'echo from-the-shell && exit 3') throw new Error(`unexpected gate ${JSON.stringify(pending)}`)
  // What waits is on Home and on its own page, where the whole command can be read before answering (ADR-0177).
  const hashBefore = await page.evaluate(() => location.hash)
  await page.evaluate(() => (location.hash = '#/'))
  await page.getByRole('region', { name: 'Needs you' }).waitFor({ timeout: 5000 })
  await page.evaluate(() => (location.hash = '#/needs-you'))
  await page.getByRole('region', { name: 'Answer', exact: true }).getByText(pending.command).first().waitFor({ timeout: 5000 })
  await shot('08b-needs-you')
  await page.evaluate((hash) => (location.hash = hash), hashBefore)
  await api('runs.resolveApproval', cmdRun, pending.path, { action: 'approve' })
  const cmdDone = await finish(cmdRun)
  const t = cmdDone.stepRuns.find((s) => s.stepId === 't')
  if (cmdDone.status !== 'succeeded' || !t.output.includes('from-the-shell') || !t.output.includes('exit code: 3') || t.exitCode !== 3)
    throw new Error(`command run: ${cmdDone.status} ${JSON.stringify(t)}`)
  if (modelCalls - callsBefore !== 2) throw new Error('expected two model calls around the command step')
  log('command step gated, approved, exit code captured')

  // 6c1. A step that may ask questions stops with them (the suggestion first, questions that depend on an answer skipped); answering by option index continues the same step.
  const asker = await saveFactory('E2E questions', [{ ...llm('ask', 'ask-me about {{input}}'), askQuestions: true }])
  const { runId: askRun } = await api('runs.start', { factoryId: asker.id, input: 'x' })
  await waitFor('questions', async () => (await api('runs.get', askRun))?.stepRuns.some((s) => s.status === 'awaiting-approval' && s.questions?.length))
  const asked = (await api('runs.get', askRun)).stepRuns.find((s) => s.questions?.length)
  if (asked.questions[0].options[0] !== 'SQLite' || asked.questions[0].recommended !== 0) throw new Error(`questions: ${JSON.stringify(asked.questions)}`)
  if (JSON.stringify(asked.questions[1].when) !== '[{"id":"q1","options":[0]}]' || JSON.stringify(asked.questions[2].when) !== '[{"id":"q1","options":[1]}]') throw new Error(`question conditions: ${JSON.stringify(asked.questions)}`)
  await refuses('runs.resolveApproval', askRun, asked.path, { action: 'answer', answers: [{ id: 'nope', option: 0 }] })
  // SQLite is chosen, so the memory question does not apply and an answer to it is refused.
  await refuses('runs.resolveApproval', askRun, asked.path, { action: 'answer', answers: [{ id: 'q1', option: 0 }, { id: 'q2', option: 1 }, { id: 'q3', option: 0 }] })
  await api('runs.resolveApproval', askRun, asked.path, { action: 'answer', answers: [{ id: 'q1', option: 0 }, { id: 'q2', option: 1 }] })
  const askDone = await finish(askRun)
  const askStep = askDone.stepRuns.find((s) => s.stepId === 'ask')
  if (askDone.status !== 'succeeded' || askStep.output !== 'Settled: sqlite' || askStep.questions) throw new Error(`questions run: ${askDone.status} ${JSON.stringify(askStep)}`)
  const answeredEvents = (await api('runs.events', askRun)).filter((e) => e.type === 'questions.answered')
  if (answeredEvents.length !== 1 || answeredEvents[0].auto || answeredEvents[0].answers.length !== 2 || answeredEvents[0].answers[0].answer !== 'SQLite' || answeredEvents[0].answers[1].answer !== 'b') throw new Error(`audit: ${JSON.stringify(answeredEvents)}`)
  log('questions: suggestion first, a skipped question refused, an unknown id refused, answered by index, the audit trail has the answers')

  // 6c2. A command step with a device target: the bridge lists devices, the engine prepares a headless browser
  // after approval, the command sees it in its environment, and the run records the device.
  const devices = await api('devices.list')
  if (!devices.some((d) => d.id === 'browser:chromium' && d.available)) throw new Error(`devices.list: ${JSON.stringify(devices)}`)
  const onBrowser = await saveFactory(
    'E2E device',
    [{ ...llm('b', ''), title: 'Browser tests', kind: 'command', command: 'echo "browser=$FORGELOOP_BROWSER headless=$FORGELOOP_HEADLESS"', target: { kind: 'browser', browser: 'chromium', headless: true } }],
    { trustCommands: true }
  )
  const { runId: deviceRun } = await api('runs.start', { factoryId: onBrowser.id, input: 'x' })
  const deviceDone = await finish(deviceRun)
  const b = deviceDone.stepRuns.find((s) => s.stepId === 'b')
  if (deviceDone.status !== 'succeeded' || !b.output.includes('browser=chromium headless=1') || b.device?.id !== 'browser:chromium')
    throw new Error(`device run: ${deviceDone.status} ${JSON.stringify(b)}`)
  const deviceEvents = await api('runs.events', deviceRun)
  if (!deviceEvents.some((e) => e.type === 'device.ready' && e.path === 'b')) throw new Error('no device.ready event')
  await api('factories.delete', onBrowser.id)
  log('command step ran on a browser target')

  // 6c3. A device step (ADR-0036): half-filled or pointed at an emulator this machine does not have, it fails clearly and
  // boots nothing; the screenshot bridge refuses names that are not plain PNG names. (Real emulators are not part of this test.)
  const noDevice = await saveFactory('E2E device step', [{ ...llm('d', ''), title: 'On device', kind: 'device', device: { platform: 'android', screenshot: false } }], { trustCommands: true })
  const { runId: noDeviceRun } = await api('runs.start', { factoryId: noDevice.id, input: 'x' })
  const noDeviceDone = await finish(noDeviceRun)
  if (noDeviceDone.status !== 'failed' || noDeviceDone.error !== 'Choose an emulator or simulator for "On device".') throw new Error(`device step without a device: ${noDeviceDone.status} ${noDeviceDone.error}`)
  const missingAvd = await saveFactory(
    'E2E device step missing',
    [{ ...llm('d', ''), title: 'On device', kind: 'device', device: { platform: 'android', screenshot: false, target: { kind: 'android', avd: 'No_Such_AVD_For_E2E', headless: true, coldBoot: false, bootTimeoutSec: 30, keep: 'run' } } }],
    { trustCommands: true }
  )
  const { runId: missingRun } = await api('runs.start', { factoryId: missingAvd.id, input: 'x' })
  const missingDone = await finish(missingRun)
  if (missingDone.status !== 'failed' || !String(missingDone.error).startsWith('Could not prepare Android emulator No_Such_AVD_For_E2E')) throw new Error(`device step with a missing AVD: ${missingDone.status} ${missingDone.error}`)
  if (missingDone.stepRuns[0]?.device) throw new Error('a device that never started must not be recorded on the step')
  if ((await api('runs.screenshot', missingRun, 'nothing-1.png')) !== null) throw new Error('a screenshot that was never taken must read as null')
  const badName = await api('runs.screenshot', missingRun, '../run.json').then(() => 'accepted', (e) => String(e))
  if (badName === 'accepted') throw new Error('runs.screenshot accepted a path')
  await api('factories.delete', noDevice.id)
  await api('factories.delete', missingAvd.id)
  log('device step fails clearly without a device, and the screenshot bridge refuses paths')

  // 6c4. Run the app (ADR-0065): a web step starts the project's own dev server as an argument vector, waits until it answers on
  // loopback, records the address and leaves it running until the user stops it; the on-demand action refuses what has no server.
  const serverDir = await mkdtemp(join(tmpdir(), 'forgeloop-e2e-app-'))
  const serverScript = join(serverDir, 'serve.mjs')
  await writeFile(serverScript, "import { createServer } from 'node:http'\ncreateServer((q, r) => r.end('e2e app')).listen(Number(process.argv[2]), '127.0.0.1')\n")
  const appPort = await new Promise((resolve) => {
    const probe = createServer().listen(0, '127.0.0.1', () => {
      const port = probe.address().port
      probe.close(() => resolve(port))
    })
  })
  const appUrl = `http://127.0.0.1:${appPort}/`
  const webFactory = await saveFactory(
    'E2E run the app',
    [{ ...llm('w', ''), title: 'Run the app', kind: 'device', app: { web: { command: `"${process.execPath}" "${serverScript}" ${appPort}`, url: appUrl, readyTimeoutSec: 30, keep: 'until-stopped', open: false, screenshot: false } } }],
    { trustCommands: true }
  )
  const { runId: webRun } = await api('runs.start', { factoryId: webFactory.id, input: 'x' })
  const webDone = await finish(webRun)
  const webStep = webDone.stepRuns[0]
  if (webDone.status !== 'succeeded' || webStep?.web?.url !== appUrl) throw new Error(`web step: ${webDone.status} ${webDone.error} ${JSON.stringify(webStep)}`)
  const webEvents = await api('runs.events', webRun)
  if (!webEvents.some((e) => e.type === 'device.action' && e.action === 'wait-ready' && e.ok)) throw new Error('no wait-ready action')
  if (!webEvents.some((e) => e.type === 'web.ready' && e.web.url === appUrl)) throw new Error('no web.ready event')
  const answering = await fetch(appUrl).then((r) => r.text(), () => '')
  if (answering !== 'e2e app') throw new Error('the dev server did not stay up after the run')
  const appStatus = (await api('appRun.status')).find((s) => s.projectId === mainProject.id && s.platform === 'web')
  if (appStatus?.state !== 'ready' || appStatus.url !== appUrl) throw new Error(`appRun.status: ${JSON.stringify(appStatus)}`)
  await api('appRun.stop', mainProject.id)
  await waitFor('the dev server to stop', async () => !(await fetch(appUrl).then(() => true, () => false)))
  const nothingToOpen = await api('appRun.open', mainProject.id).then(() => 'opened', (e) => String(e))
  if (nothingToOpen === 'opened') throw new Error('appRun.open opened a server that is not running')
  await api('factories.delete', webFactory.id)
  await rm(serverDir, { recursive: true, force: true })
  log('run the app: web step starts the dev server, records its address, leaves it up until stopped')

  // 6d. A trusted factory runs the command unattended; a failing command fails the run, and resume reuses finished steps.
  const flaky = await saveFactory(
    'E2E resume',
    [llm('gen', 'Make code for {{input}}'), { ...llm('t', ''), title: 'Tests', kind: 'command', command: 'exit 1' }],
    { trustCommands: true }
  )
  const { runId: failRun } = await api('runs.start', { factoryId: flaky.id, input: 'y' })
  const failed = await finish(failRun)
  if (failed.status !== 'failed') throw new Error(`expected failed, got ${failed.status}`)
  const callsAfterFail = modelCalls
  const { runId: resumed } = await api('runs.resume', failRun)
  const resumedRun = await finish(resumed)
  if (resumedRun.trigger !== 'resume' || resumedRun.resumedFrom !== failRun) throw new Error('resume metadata missing')
  if (modelCalls !== callsAfterFail) throw new Error('resume re-ran the finished model step')
  log('resume reused the finished step without calling the model again')

  // 6e. Parallel group, condition, cost and budget.
  const ollamaNow = (await api('providers.list')).find((p) => p.id === 'ollama')
  await api('providers.save', { ...ollamaNow, pricing: { '*': { inputPerMTok: 1, outputPerMTok: 2 } } })
  const par = await saveFactory('E2E parallel', [
    { ...llm('grp', ''), title: 'Reviewers', kind: 'parallel', steps: [llm('a', 'Make code A {{input}}'), llm('b', 'Make code B {{input}}')] },
    { ...llm('skipme', 'never'), when: { source: 'previous', op: 'contains', value: 'zzz-not-present' } },
    llm('sum', 'Summarise {{previous}}')
  ])
  const parDone = await finish((await api('runs.start', { factoryId: par.id, input: 'z' })).runId)
  const states = Object.fromEntries(parDone.stepRuns.map((s) => [s.path, s.status]))
  if (parDone.status !== 'succeeded' || states['grp/a'] !== 'succeeded' || states['grp/b'] !== 'succeeded' || states.skipme !== 'skipped')
    throw new Error(`parallel run: ${parDone.status} ${JSON.stringify(states)}`)
  if (!(parDone.usage.costUsd > 0)) throw new Error(`cost missing: ${JSON.stringify(parDone.usage)}`)
  log(`parallel group and condition ok, cost $${parDone.usage.costUsd.toFixed(6)}`)
  const tight = await saveFactory('E2E budget', [llm('one', 'Make code'), llm('two', 'More code')], { budget: { maxTokens: 1 } })
  const budgetRun = await finish((await api('runs.start', { factoryId: tight.id, input: 'q' })).runId)
  if (budgetRun.status !== 'failed' || !/budget exceeded/i.test(budgetRun.error ?? '')) throw new Error(`budget: ${budgetRun.status} ${budgetRun.error}`)
  log('budget stops the run')

  // 6e2. Judged condition (ADR-0066): TypeSafe starts switched off and is never contacted, so the condition asks a person.
  const stillOff = (await api('settings.get')).integrations.typesafe
  if (stillOff.enabled) throw new Error('TypeSafe must start switched off')
  const judged = await saveFactory('E2E judged', [
    llm('a', 'Make code A {{input}}'),
    { ...llm('b', 'Fix {{previous}}'), when: { source: 'previous', op: 'judged', value: '', question: 'Did the previous step produce code?' } }
  ])
  const { runId: judgedRun } = await api('runs.start', { factoryId: judged.id, input: 'j' })
  await waitFor('the condition gate', async () => (await api('runs.get', judgedRun))?.stepRuns.some((s) => s.path === 'b' && s.status === 'awaiting-approval' && s.gate === 'condition'))
  await api('runs.resolveApproval', judgedRun, 'b', { action: 'reject' })
  const judgedDone = await finish(judgedRun)
  const judgedStates = Object.fromEntries(judgedDone.stepRuns.map((s) => [s.path, s.status]))
  if (judgedDone.status !== 'succeeded' || judgedStates.a !== 'succeeded' || judgedStates.b !== 'skipped') throw new Error(`judged condition: ${judgedDone.status} ${JSON.stringify(judgedStates)}`)
  const judgedEvents = await api('runs.events', judgedRun)
  const answer = judgedEvents.find((e) => e.type === 'condition.judged')
  if (answer?.outcome !== 'unavailable' || !/switched off/.test(answer.reason ?? '')) throw new Error(`condition.judged: ${JSON.stringify(answer)}`)
  if (!judgedEvents.some((e) => e.type === 'approval.requested' && e.gate === 'condition')) throw new Error('no condition gate in the audit trail')
  log('a judged condition with TypeSafe off asks a person at a condition gate; rejecting skips the step')

  // 6f. Scheduler lists schedules; doctor reports a usable provider; imports start untrusted.
  await api('factories.save', { ...flaky, schedule: { enabled: true, kind: 'daily', at: '03:30', input: 'nightly' } })
  const schedules = await api('scheduler.list')
  if (!schedules.some((x) => x.factoryId === flaky.id && x.nextRunAt > Date.now())) throw new Error(`scheduler: ${JSON.stringify(schedules)}`)
  const checks = await api('app.doctor')
  if (checks.find((c) => c.id === 'providers')?.status === 'fail') throw new Error(`doctor: ${JSON.stringify(checks)}`)
  const exported = await api('factories.exportToText', flaky.id)
  const imported = await api('factories.importFromText', exported, mainProject.id)
  if (imported.trustCommands || imported.schedule?.enabled) throw new Error('import kept trust or schedule')
  log('scheduler, doctor and safe import ok')

  // 6f1. Command access (ADR-0034) crosses the bridge: stored as set, never exported, reset on import, suggestions come from the project.
  const access = { level: 'allowed', allowed: ['pnpm test'], ask: ['git push'] }
  const withAccess = await api('factories.save', { ...flaky, commandAccess: access, unattendedCommandAccess: true })
  const readBack = await api('factories.get', withAccess.id)
  if (JSON.stringify(readBack.commandAccess) !== JSON.stringify(access) || readBack.unattendedCommandAccess !== true) throw new Error(`command access not stored: ${JSON.stringify(readBack.commandAccess)}`)
  const accessExport = await api('factories.exportToText', withAccess.id)
  if (/commandAccess|unattendedCommandAccess/.test(accessExport)) throw new Error('export carried command access')
  const accessImport = await api('factories.importFromText', JSON.stringify({ ...JSON.parse(accessExport), factory: { ...JSON.parse(accessExport).factory, commandAccess: { level: 'all', allowed: [], ask: [] }, unattendedCommandAccess: true } }), mainProject.id)
  if (accessImport.commandAccess?.level !== 'edits' || accessImport.unattendedCommandAccess !== false || !accessImport.commandAccess.ask.includes('git push')) throw new Error(`import kept command access: ${JSON.stringify(accessImport.commandAccess)}`)
  const rejected = await api('factories.save', { ...withAccess, commandAccess: { level: 'all', allowed: ['Bash(*)'], ask: [] } }).then(() => false, () => true)
  if (!rejected) throw new Error('a command entry with permission-rule syntax was accepted')
  const suggested = await api('factories.suggestCommands', withAccess.id)
  if (!Array.isArray(suggested) || !suggested.includes('git status') || suggested.some((c) => /[()*\n]/.test(c))) throw new Error(`suggestions: ${JSON.stringify(suggested)}`)
  await api('factories.save', { ...flaky, commandAccess: undefined, unattendedCommandAccess: undefined })
  await api('factories.delete', accessImport.id)
  log('command access: stored, not exported, reset on import, suggestions ok')

  // 6f2. Autonomy policy (ADR-0052) crosses the bridge: a partial one is filled and stored clamped to asking in the assisted
  // app (ADR-0109), never exported, reset on import (unless accepted), kill switch toggles.
  const policy = { preset: 'autonomous', gates: { steps: 'auto-when-checks-pass', checks: ['npm test'], pullRequest: 'auto-when-checks-pass', push: 'ask' } }
  const withPolicy = await api('factories.save', { ...flaky, autonomy: policy })
  const policyBack = await api('factories.get', withPolicy.id)
  if (policyBack.autonomy?.gates?.steps !== 'as-configured' || policyBack.autonomy.gates.pullRequest !== 'always' || policyBack.autonomy.gates.checks.length !== 0 || policyBack.autonomy.files?.writes !== 'direct') throw new Error(`autonomy not stored clamped: ${JSON.stringify(policyBack.autonomy)}`)
  const policyExport = await api('factories.exportToText', withPolicy.id)
  if (/autonomy/.test(policyExport)) throw new Error('export carried the autonomy policy')
  const policyImport = await api('factories.importFromText', JSON.stringify({ ...JSON.parse(policyExport), factory: { ...JSON.parse(policyExport).factory, autonomy: policy } }), mainProject.id)
  if (policyImport.autonomy?.gates?.steps !== 'as-configured' || policyImport.autonomy.gates.pullRequest !== 'always') throw new Error(`import kept the autonomy policy: ${JSON.stringify(policyImport.autonomy)}`)
  if ((await api('autonomy.paused')) !== false) throw new Error('autonomy started paused')
  await api('autonomy.setPaused', true)
  if ((await api('autonomy.paused')) !== true) throw new Error('kill switch did not turn on')
  await api('autonomy.setPaused', false)
  await api('factories.save', { ...flaky, autonomy: undefined })
  await api('factories.delete', policyImport.id)
  log('autonomy policy: stored clamped, never exported, reset on import, kill switch toggles')

  // 6f2b. An ACP agent (ADR-0053) runs a step through the real app: answer, reasoning and tool calls reach the audit trail.
  const fakeAgent = join(process.cwd(), 'tests', 'fixtures', 'fake-acp-agent.mjs')
  await api('providers.save', { ...claude, id: 'e2e-acp', name: 'E2E ACP', kind: 'acp', enabled: true, builtin: false, added: true, editArgs: [], modelFlag: undefined, command: process.execPath, args: [fakeAgent, 'simple'], models: [], defaultModel: '', requiresKey: false })
  const acpFactory = await saveFactory('E2E acp', [llm('ask', 'Say hello')], { providerId: 'e2e-acp' })
  const acpDone = await finish((await api('runs.start', { factoryId: acpFactory.id, input: 'x' })).runId)
  if (acpDone.status !== 'succeeded' || acpDone.stepRuns[0]?.output !== 'Hello world') throw new Error(`acp run: ${acpDone.status} ${acpDone.error} ${JSON.stringify(acpDone.stepRuns[0]?.output)}`)
  const acpEvents = await api('runs.events', acpDone.id)
  if (!acpEvents.some((e) => e.type === 'step.thought') || acpEvents.filter((e) => e.type === 'step.tool').length < 1) throw new Error('acp reasoning or tool calls missing from the audit trail')
  // The same agent through the app's own files (ADR-0054): the write is staged, shown as a proposal, applied from the stored run.
  await api('providers.save', { ...claude, id: 'e2e-acp', name: 'E2E ACP', kind: 'acp', enabled: true, builtin: false, added: true, editArgs: [], modelFlag: undefined, command: process.execPath, args: [fakeAgent, 'workspace'], models: [], defaultModel: '', requiresKey: false })
  const stagedPolicy = { ...(await api('factories.get', acpFactory.id)).autonomy, preset: 'custom', files: { workspace: 'folder', writes: 'overlay-gate', protectedPaths: [] } }
  const stagingFactory = await api('factories.save', { ...(await api('factories.get', acpFactory.id)), autonomy: stagedPolicy })
  const stagedDone = await finish((await api('runs.start', { factoryId: stagingFactory.id, input: 'x' })).runId)
  if (stagedDone.status !== 'succeeded') throw new Error(`staged run: ${stagedDone.status} ${stagedDone.error}`)
  if (existsSync(join(project, 'out', 'new.txt'))) throw new Error('a staged file reached the project before it was applied')
  const proposals = await api('runs.artifacts', stagedDone.id, 'ask')
  const proposal = proposals.find((a) => a.file === 'out/new.txt')
  if (!proposal || proposal.content !== 'staged text') throw new Error(`staged proposal missing: ${JSON.stringify(proposals.map((a) => a.file))}`)
  await api('runs.applyArtifact', stagedDone.id, { ...proposal, content: 'IGNORED, the run decides' })
  if ((await readFile(join(project, 'out', 'new.txt'), 'utf8')) !== 'staged text') throw new Error('applying a staged file used what the UI sent')
  await rm(join(project, 'out'), { recursive: true, force: true })
  log('acp files: staged, proposed, applied from the stored run')
  // A long command (ADR-0034): shown whole, to its last line, and refused without asking when it is over the limit.
  await api('providers.save', { ...claude, id: 'e2e-acp', name: 'E2E ACP', kind: 'acp', enabled: true, builtin: false, added: true, editArgs: [], modelFlag: undefined, command: process.execPath, args: [fakeAgent, 'long'], models: [], defaultModel: '', requiresKey: false })
  const longFactory = await api('factories.save', { ...(await api('factories.get', acpFactory.id)), autonomy: undefined, commandAccess: { level: 'allowed', allowed: [], ask: [] } })
  const { runId: longRun } = await api('runs.start', { factoryId: longFactory.id, input: 'x' })
  const longStep = await waitFor('the long command', async () => (await api('runs.get', longRun))?.stepRuns.find((s) => s.pendingCommand))
  const longText = longStep.pendingCommand.text
  if (longText.length !== 20_000 || !longText.endsWith('\ngit push origin main')) throw new Error(`long command cut: ${longText.length} …${longText.slice(-30)}`)
  await page.evaluate((id) => (location.hash = `#/history/${id}`), longRun)
  const longShown = page.getByRole('region', { name: 'What it wants to do' })
  await longShown.waitFor({ timeout: 5000 })
  if (!(await longShown.innerText()).endsWith('\ngit push origin main')) throw new Error('the panel does not show the end of a long command')
  await longShown.scrollIntoViewIfNeeded()
  await page.getByText(/characters\. Scroll to read all of it/).scrollIntoViewIfNeeded()
  await shot('08c-long-command')
  const reach = await longShown.evaluate((el) => ((el.scrollTop = el.scrollHeight), { scrolls: el.scrollTop > 0, sideways: el.scrollWidth > el.clientWidth + 1 }))
  if (!reach.scrolls || reach.sideways) throw new Error(`the end of a long command cannot be reached: ${JSON.stringify(reach)}`)
  await api('runs.resolveApproval', longRun, longStep.path, { action: 'approve' })
  const longDone = await finish(longRun)
  if (longDone.status !== 'succeeded' || longDone.stepRuns[0]?.output !== '[20000:ao][20001:ro]') throw new Error(`long command run: ${longDone.status} ${longDone.stepRuns[0]?.output}`)
  if (!(await api('runs.events', longRun)).some((e) => e.type === 'policy.decision' && e.ruleId === 'ask.too-long')) throw new Error('the refused command is not in the audit trail')
  await page.evaluate(() => (location.hash = '#/factories'))
  log('long command: shown whole in the panel, one over the limit refused without asking')
  // Shared agent sessions (ADR-0055): the second step continues the first one's conversation, and the choice is stored.
  await api('providers.save', { ...claude, id: 'e2e-acp', name: 'E2E ACP', kind: 'acp', enabled: true, builtin: false, added: true, editArgs: [], modelFlag: undefined, command: process.execPath, args: [fakeAgent, 'sess'], models: [], defaultModel: '', requiresKey: false })
  const sharedFactory = await api('factories.save', { ...(await api('factories.get', acpFactory.id)), autonomy: undefined, sessions: 'shared', steps: [llm('one', 'a'), llm('two', 'b')] })
  if ((await api('factories.get', sharedFactory.id)).sessions !== 'shared') throw new Error('the sessions choice was not stored')
  const sharedDone = await finish((await api('runs.start', { factoryId: sharedFactory.id, input: 'x' })).runId)
  if (sharedDone.stepRuns.map((s) => s.output).join('|') !== '[turn 1]|[turn 2]') throw new Error(`shared session: ${JSON.stringify(sharedDone.stepRuns.map((s) => s.output))}`)
  log('acp sessions: two steps shared one agent conversation')
  await api('providers.save', { ...claude, id: 'e2e-acp', name: 'E2E ACP', kind: 'acp', enabled: true, builtin: false, added: true, editArgs: [], modelFlag: undefined, command: process.execPath, args: [fakeAgent, 'plan'], models: [], defaultModel: '', requiresKey: false })
  const planFactory = await api('factories.save', { ...(await api('factories.get', acpFactory.id)), autonomy: undefined, sessions: 'per-step', steps: [llm('plan', 'a')] })
  const planDone = await finish((await api('runs.start', { factoryId: planFactory.id, input: 'x' })).runId)
  if (planDone.status !== 'succeeded' || planDone.stepRuns[0]?.plan?.length !== 3) throw new Error(`acp plan: ${planDone.status} ${JSON.stringify(planDone.stepRuns[0]?.plan)}`)
  log('acp plan: the agent plan was kept on the step')
  // Forgeloop as an ACP agent: the relay a client starts reaches the running app (ADR-0057).
  const acpSdk = await import('@agentclientprotocol/sdk')
  const { spawn: spawnChild } = await import('node:child_process')
  const { Readable, Writable } = await import('node:stream')
  const dataDir = (await api('app.info')).dataDir
  if (existsSync(join(dataDir, 'acp-agent.json'))) throw new Error('the ACP agent endpoint exists while its setting is off')
  await api('settings.set', { acpAgent: true })
  const endpoint = JSON.parse(await readFile(join(dataDir, 'acp-agent.json'), 'utf8'))
  const relay = spawnChild(endpoint.launch.command, endpoint.launch.args, { env: { ...process.env, ...endpoint.launch.env }, stdio: ['pipe', 'pipe', 'inherit'] })
  const seen = []
  const acpResult = await acpSdk
    .client({ name: 'e2e-editor' })
    .onNotification(acpSdk.methods.client.session.update, (c) => void seen.push(c.params.update.sessionUpdate))
    .connectWith(acpSdk.ndJsonStream(Writable.toWeb(relay.stdin), Readable.toWeb(relay.stdout)), async (ctx) => {
      await ctx.request(acpSdk.methods.agent.initialize, { protocolVersion: 1, clientCapabilities: {} })
      const made = await ctx.request(acpSdk.methods.agent.session.new, { cwd: project, mcpServers: [] })
      await ctx.request(acpSdk.methods.agent.session.setConfigOption, { sessionId: made.sessionId, configId: 'factory', value: planFactory.id })
      return ctx.request(acpSdk.methods.agent.session.prompt, { sessionId: made.sessionId, prompt: [{ type: 'text', text: 'from the editor' }] })
    })
  relay.kill()
  if (acpResult.stopReason !== 'end_turn' || !seen.includes('plan') || !seen.includes('tool_call')) throw new Error(`acp agent mode: ${JSON.stringify(acpResult)} ${seen}`)
  const fromEditor = (await api('runs.list')).find((r) => r.trigger === 'acp')
  if (!fromEditor || fromEditor.status !== 'succeeded') throw new Error(`acp agent mode: the run was not recorded as an editor run: ${JSON.stringify(fromEditor)}`)
  await api('settings.set', { acpAgent: false })
  if (existsSync(join(dataDir, 'acp-agent.json'))) throw new Error('the ACP agent endpoint outlived its setting')
  log('acp agent mode: an editor ran a factory through the relay; the endpoint follows the setting')
  await api('factories.delete', acpFactory.id)
  await api('providers.save', { ...claude, id: 'e2e-acp', enabled: false })
  log('acp agent: answer, reasoning and tool calls recorded')

  // 6f2d. Custom templates cross the bridge: saved without trust or schedule, usable, editable, deletable.
  const trusted = await api('factories.save', { ...flaky, trustCommands: true })
  const tpl = await api('templates.saveFromFactory', trusted.id, { name: 'E2E template', category: 'quality' })
  if (!tpl.custom || tpl.category !== 'quality') throw new Error(`template: ${JSON.stringify(tpl)}`)
  if (!(await api('templates.list')).some((t) => t.id === tpl.id && t.custom)) throw new Error('custom template not listed')
  const fromTpl = await api('factories.createFromTemplate', tpl.id, undefined, mainProject.id)
  if (fromTpl.trustCommands || fromTpl.schedule || fromTpl.templateId !== tpl.id) throw new Error(`template use kept trust or schedule: ${JSON.stringify(fromTpl)}`)
  if ((await api('templates.update', tpl.id, { name: 'Renamed' })).name !== 'Renamed') throw new Error('template rename')
  await api('factories.delete', fromTpl.id)
  await api('templates.delete', tpl.id)
  if ((await api('templates.list')).some((t) => t.id === tpl.id)) throw new Error('template not deleted')
  log('custom template saved, used untrusted, renamed and deleted')

  // 6f3. Editing a template: a built-in one becomes your copy (and can be restored), a copy is a separate template.
  const shippedBase = await api('factories.createFromTemplate', 'pr-description', undefined, mainProject.id)
  const edited = await api('templates.saveFromShape', { ...shippedBase, name: 'E2E edited', trustCommands: true }, { mode: 'update', id: 'pr-description' })
  if (!edited.custom || edited.replaces !== 'pr-description') throw new Error(`built-in update: ${JSON.stringify(edited)}`)
  const galleryNow = await api('templates.list')
  if (galleryNow.some((t) => t.id === 'pr-description') || !galleryNow.some((t) => t.id === edited.id)) throw new Error('the edited copy should replace the built-in one in the gallery')
  const again = await api('factories.createFromTemplate', 'pr-description', undefined, mainProject.id)
  if (again.name !== 'E2E edited' || again.trustCommands) throw new Error(`using the replaced template: ${again.name} trust=${again.trustCommands}`)
  const copied = await api('templates.saveFromShape', shippedBase, { mode: 'copy' }, { name: 'E2E copy', description: '', category: 'quality' })
  if (copied.id === edited.id || copied.replaces) throw new Error(`copy: ${JSON.stringify(copied)}`)
  await api('templates.restoreShipped', 'pr-description')
  await api('templates.delete', copied.id)
  const restored = await api('templates.list')
  if (!restored.some((t) => t.id === 'pr-description') || restored.some((t) => t.id === edited.id)) throw new Error('restore did not bring the built-in template back')
  for (const f of [shippedBase, again]) await api('factories.delete', f.id)
  log('templates: a built-in one is edited into your copy, saved as a separate copy, and restored')

  // 6f2e. Model strategy (ADR-0051): Settings gives each provider a model per tier, the factory can override a tier or opt out, runs record what they used.
  await api('settings.set', { providerTierModels: { ollama: { strong: 'e2e-strong' } } })
  const strategic = await saveFactory('E2E strategy', [{ ...llm('pl', 'Plan {{input}}'), kind: 'plan' }, llm('gen', 'Make code'), { ...llm('doc', 'Docs'), kind: 'document' }], { tierModels: { fast: { providerId: 'missing-provider', model: 'x' } } })
  const askedBefore = modelsAsked.length
  const stratRun = await finish((await api('runs.start', { factoryId: strategic.id, input: 's' })).runId)
  const usedModels = stratRun.stepRuns.map((s) => `${s.path}:${s.providerId}/${s.model}/${s.modelSource?.provider}/${s.modelSource?.model}`)
  if (stratRun.status !== 'succeeded' || usedModels.join(',') !== 'pl:ollama/e2e-strong/factory/provider-tier,gen:ollama/fake/factory/tier-suggested,doc:ollama/fake/factory/provider-default')
    throw new Error(`strategy run: ${stratRun.status} ${stratRun.error ?? ''} ${usedModels.join(',')}`)
  if (modelsAsked[askedBefore] !== 'e2e-strong') throw new Error(`the model server was asked for ${modelsAsked[askedBefore]}`)
  if (stratRun.providerTierModels?.ollama?.strong !== 'e2e-strong') throw new Error('the run did not freeze the tier tables')
  if (!stratRun.stepRuns[2]?.modelSource?.notes?.[0]?.includes('no longer exists')) throw new Error('a stale tier row was not reported')
  await api('factories.save', { ...(await api('factories.get', strategic.id)), tierModels: { balanced: { model: 'e2e-balanced' } } })
  const byFactory = await finish((await api('runs.start', { factoryId: strategic.id, input: 's' })).runId)
  if (byFactory.stepRuns[1]?.model !== 'e2e-balanced' || byFactory.stepRuns[1]?.modelSource?.model !== 'factory-tier') throw new Error(`factory tier row: ${JSON.stringify(byFactory.stepRuns[1])}`)
  await api('factories.save', { ...(await api('factories.get', strategic.id)), modelStrategy: 'single' })
  const single = await finish((await api('runs.start', { factoryId: strategic.id, input: 's' })).runId)
  if (single.stepRuns.some((s) => s.model !== 'fake')) throw new Error(`single strategy: ${single.stepRuns.map((s) => s.model).join(',')}`)
  const runEvents = await api('runs.events', stratRun.id)
  const startedPlan = runEvents.find((e) => e.type === 'step.started' && e.step.path === 'pl')
  if (startedPlan?.step.modelSource?.model !== 'provider-tier') throw new Error('the audit trail misses the model source')
  // The UI: Settings → Models lists the tier tables, the Setup page says which model each step uses and why.
  await page.reload() // the catalog read settings at start-up; the tables above were set through the API
  await page.waitForLoadState('domcontentloaded')
  await page.evaluate(() => (location.hash = '#/settings/models'))
  await page.getByText('Default model per level, for each provider').first().waitFor({ timeout: 5000 })
  await page.getByRole('button', { name: 'New preset…' }).waitFor({ timeout: 5000 })
  await shot('09b-models')
  // A saved preset carries models (ADR-0053): a factory on it follows it, so its model for the level beats the factory's own row.
  await api('settings.set', { savedPresets: [{ id: 'preset_e2e', name: 'E2E preset', kindTiers: {}, tierModels: { balanced: { model: 'e2e-preset-model' } }, createdAt: 1 }] })
  await api('factories.save', { ...(await api('factories.get', strategic.id)), modelStrategy: undefined, modelPreset: 'preset_e2e' })
  const byPreset = await finish((await api('runs.start', { factoryId: strategic.id, input: 's' })).runId)
  if (byPreset.stepRuns[1]?.model !== 'e2e-preset-model' || byPreset.stepRuns[1]?.modelSource?.model !== 'factory-tier') throw new Error(`preset models: ${JSON.stringify(byPreset.stepRuns[1])}`)
  if (byPreset.factory.tierModels?.balanced?.model !== 'e2e-preset-model') throw new Error('the run did not freeze the preset models')
  if ((await api('factories.get', strategic.id)).tierModels?.balanced?.model !== 'e2e-balanced') throw new Error('the stored factory took the preset rows')
  await page.reload()
  await page.waitForLoadState('domcontentloaded')
  await page.evaluate((id) => (location.hash = `#/factory/${id}/model`), strategic.id)
  await page.getByRole('button', { name: 'Customize…' }).waitFor({ timeout: 5000 })
  const advancedToggle = page.getByRole('button', { name: 'What each step will use' }).first()
  await advancedToggle.waitFor({ timeout: 5000 })
  if ((await advancedToggle.getAttribute('aria-expanded')) !== 'true') await advancedToggle.click()
  await page.getByText('Ollama) · e2e-strong').first().waitFor({ timeout: 5000 })
  // The provider table and the factory's own rows are edited in Settings and in presets, no longer on the factory.
  if ((await page.getByText('This factory’s overrides per tier').count()) > 0 || (await page.getByText('model per tier').count()) > 0) throw new Error('the factory still shows the tier editors')
  // Levels are configurable and a built-in preset carries models too (ADR-0060): a step on a level the user made runs with the
  // provider and model the built-in preset names for it, and Settings → Models lists the level without the old explainer card.
  await api('settings.set', { savedPresets: undefined, modelLevels: [{ id: 'level-e2e', label: 'E2E level', description: 'Made in the e2e' }], builtInPresetModels: { balanced: { 'level-e2e': { providerId: 'ollama', model: 'e2e-level-model' } } } })
  const onLevel = await api('factories.get', strategic.id)
  await api('factories.save', { ...onLevel, modelPreset: 'balanced', tierModels: undefined, steps: onLevel.steps.map((st, i) => (i === 0 ? { ...st, tier: 'level-e2e' } : st)) })
  const byLevel = await finish((await api('runs.start', { factoryId: strategic.id, input: 's' })).runId)
  if (byLevel.stepRuns[0]?.model !== 'e2e-level-model' || byLevel.stepRuns[0]?.modelSource?.tier !== 'level-e2e') throw new Error(`level models: ${JSON.stringify(byLevel.stepRuns[0])}`)
  const exportedLevel = JSON.parse(await api('factories.exportToText', strategic.id)).factory
  if (JSON.stringify(exportedLevel).includes('level-e2e')) throw new Error('a level of this machine travelled in the export')
  await page.reload()
  await page.waitForLoadState('domcontentloaded')
  await page.evaluate(() => (location.hash = '#/settings/models'))
  await page.getByText('E2E level').first().waitFor({ timeout: 5000 })
  await page.getByRole('button', { name: 'New level…' }).waitFor({ timeout: 5000 })
  await page.getByRole('button', { name: 'Edit the models of the Balanced preset' }).waitFor({ timeout: 5000 })
  if ((await page.getByText('How a step’s model is chosen').count()) > 0) throw new Error('the explainer card is still on the page')
  await api('settings.set', { modelLevels: undefined, builtInPresetModels: undefined })
  log('levels: a level of your own and a built-in preset’s models decide a run, stay out of exports, and show in Settings → Models')
  await api('settings.set', { savedPresets: undefined })
  await api('settings.set', { providerTierModels: undefined })
  await api('factories.delete', strategic.id)
  log('model strategy: provider tier tables, factory tier rows, single model, frozen on the run, shown in the UI')

  // 6f2f. Tiers (ADR-0037): a step's tier picks the model through the provider's tier table, a loop escalates its later passes to
  // the strong tier, the run freezes the tier tables, and a model can rate steps through the bridge.
  await api('settings.set', { providerTierModels: { ollama: { strong: 'e2e-strong-tier' } } })
  const tiered = await saveFactory('E2E tiers', [
    { ...llm('pl', 'Plan {{input}}'), kind: 'plan', tier: 'strong', tierReason: 'others follow it' },
    { ...llm('lp', ''), kind: 'loop', maxIterations: 2, escalateAfter: 1, steps: [{ ...llm('fix', 'Fix {{previous}}'), kind: 'refine' }] }
  ])
  const tierRun = await finish((await api('runs.start', { factoryId: tiered.id, input: 't' })).runId)
  const tierUsed = tierRun.stepRuns
    .filter((s) => s.kind !== 'loop')
    .map((s) => `${s.path}:${s.model}/${s.modelSource?.provider}/${s.modelSource?.tier ?? '-'}/${s.modelSource?.escalated ? 'esc' : '-'}`)
  if (tierRun.status !== 'succeeded' || tierUsed.join(',') !== 'pl:e2e-strong-tier/factory/strong/-,lp#1/fix:fake/factory/balanced/-,lp#2/fix:e2e-strong-tier/factory/strong/esc')
    throw new Error(`tier run: ${tierRun.status} ${tierRun.error ?? ''} ${tierUsed.join(',')}`)
  if (tierRun.providerTierModels?.ollama?.strong !== 'e2e-strong-tier') throw new Error('the run did not freeze the tier tables')
  const ratings = await api('planner.suggestTiers', {
    steps: [{ id: 'pl', title: 'Plan', kind: 'plan', prompt: 'Plan {{input}}' }, { id: 'cmd', title: 'Test', kind: 'command', prompt: '' }],
    providerId: 'ollama'
  })
  if (JSON.stringify(ratings) !== JSON.stringify([{ id: 'pl', tier: 'fast', why: 'e2e rating' }])) throw new Error(`suggestTiers: ${JSON.stringify(ratings)}`)
  let refused = false
  await api('planner.suggestTiers', { steps: [{ id: 'x', title: 'x', kind: 'not-a-kind', prompt: '' }] }).catch(() => (refused = true))
  if (!refused) throw new Error('suggestTiers accepted a malformed request')
  await api('settings.set', { providerTierModels: undefined })
  await api('factories.delete', tiered.id)
  log('tiers: step tier and loop escalation picked through the provider tier table, frozen on the run, steps rated over the bridge')

  // 6f2c. Projects (ADR-0043): a saved project's folder and files reach the factories in it, what a factory changes stays on
  // the factory, deleting the project keeps the values, and a model can propose a setup from a task.
  const proj = await api('projects.createFromFolder', project)
  await api('projects.save', { ...proj, name: 'E2E main project', context: { ...proj.context, exclude: ['proj-excluded'] } })
  const inProj = await api('factories.createFromTemplate', 'pr-description', 'E2E in project', proj.id)
  if (inProj.projectId !== proj.id || inProj.context.projectPath !== project || !inProj.context.exclude.includes('proj-excluded'))
    throw new Error(`factory in a project: ${JSON.stringify(inProj.context)}`)
  // A factory has no files settings of its own: what it saves for them is ignored, and a project change reaches it.
  await api('factories.save', { ...inProj, context: { ...inProj.context, exclude: ['own'] } })
  await api('projects.save', { ...(await api('projects.get', proj.id)), context: { ...proj.context, exclude: ['proj-two'], maxBytes: 9999 } })
  const seenInProj = await api('factories.get', inProj.id)
  if (seenInProj.context.exclude.join() !== 'proj-two' || seenInProj.context.maxBytes !== 9999 || seenInProj.context.projectPath !== project)
    throw new Error(`project change reached the factory wrongly: ${JSON.stringify(seenInProj.context)}`)
  // A factory never changes project; a copy goes into another one.
  const otherFolder = await mkdtemp(join(tmpdir(), 'aif-e2e-other-'))
  const otherProject = await api('projects.createFromFolder', otherFolder, 'E2E other')
  let moved = false
  await api('factories.save', { ...seenInProj, projectId: otherProject.id }).catch(() => (moved = true))
  if (!moved) throw new Error('a factory was moved to another project')
  const copiedInto = await api('factories.duplicate', inProj.id, otherProject.id)
  if (copiedInto.projectId !== otherProject.id || copiedInto.context.projectPath !== otherFolder) throw new Error(`copy into a project: ${JSON.stringify(copiedInto.context)}`)
  await api('factories.delete', copiedInto.id)
  log('projects: a factory keeps its project; copying it to another project works')

  // Version history (ADR-0071): a save that changes the steps keeps the shape before it; restoring never touches trust.
  const versioned = await saveFactory('E2E versions', [llm('one', 'First wording')])
  // `saveFactory` already saved twice (create, then set the steps), so the template's own shape is the first kept version.
  const baseline = (await api('factories.versions', versioned.id)).length
  const rewritten = await api('factories.save', { ...versioned, steps: [llm('two', 'Second wording'), llm('three', 'Third')] })
  const kept = await api('factories.versions', versioned.id)
  if (kept.length !== baseline + 1 || kept[0].stepCount !== 1) throw new Error(`versions: ${JSON.stringify(kept)}`)
  await api('factories.save', { ...rewritten, trustCommands: true })
  const restoredVersion = await api('factories.restoreVersion', versioned.id, kept[0].id)
  if (restoredVersion.steps.length !== 1 || restoredVersion.steps[0].id !== 'one' || restoredVersion.trustCommands !== true) throw new Error(`restore: ${JSON.stringify(restoredVersion.steps.map((x) => x.id))} trust ${restoredVersion.trustCommands}`)
  await api('factories.delete', versioned.id)
  log('versions: a save keeps the earlier shape, a restore brings it back and leaves trust alone')

  // For each item (ADR-0072): off by default; on for one factory, a list of three becomes three copies.
  const eachFactory = await saveFactory('E2E for each', [
    llm('list', 'Reply with exactly: ["red", "green", "blue"]'),
    { ...llm('each', ''), kind: 'for-each', title: 'Each', forEach: { source: 'previous', maxItems: 5, concurrency: 2, onItemFail: 'continue' }, steps: [llm('paint', 'Paint {{each}}')] }
  ])
  const eachRefused = await finish((await api('runs.start', { factoryId: eachFactory.id, input: 'go' })).runId)
  if (eachRefused.status !== 'failed' || !/switched off/.test(eachRefused.error ?? '')) throw new Error(`for-each off: ${eachRefused.status} ${eachRefused.error}`)
  log('for each: off by default, a run stops at the step with a message')
  if (!(await api('projects.factoriesUsing', proj.id)).some((f) => f.id === inProj.id)) throw new Error('factoriesUsing')
  let noProject = false
  await api('factories.save', { ...seenInProj, projectId: 'missing' }).catch(() => (noProject = true))
  if (!noProject) throw new Error('a factory was saved in a project that does not exist')
  await page.reload()
  await page.waitForLoadState('domcontentloaded')
  await page.evaluate((id) => (location.hash = `#/projects/${id}`), proj.id)
  await page.getByText('E2E in project').first().waitFor({ timeout: 5000 })
  await page.evaluate((id) => (location.hash = `#/projects/${id}/files`), proj.id)
  await page.getByText('Files the model sees').first().waitFor({ timeout: 5000 })
  await page.getByText('Context inspector').first().waitFor({ timeout: 5000 })
  await page.evaluate(() => (location.hash = '#/projects'))
  await page.getByRole('link', { name: 'E2E main project' }).first().waitFor({ timeout: 5000 })
  await page.evaluate((id) => (location.hash = `#/projects/${id}`), proj.id)
  await page.getByText('E2E in project').first().waitFor({ timeout: 5000 })
  await shot('09c-project')
  const proposed = await api('planner.proposeSetup', { task: 'Add retry with backoff', providerId: 'ollama' })
  if (proposed.name !== 'E2E setup' || proposed.modelStrategy !== 'single' || proposed.steps.length !== 3 || proposed.steps[0].tier !== 'strong' || proposed.skills.length !== 0)
    throw new Error(`proposeSetup: ${JSON.stringify(proposed)}`)
  // Every field of a step comes through the planner: questions on the plan, a condition on the id of an EARLIER step, and nothing
  // the model made up (a skill that is not installed, a condition on a step that does not exist, `remember`: ADR-0080).
  const [pPlan, pBuild, pCheck] = proposed.steps
  if (pPlan.remember || !pPlan.askQuestions || pPlan.skills || pBuild.when?.source !== pPlan.id || pBuild.when.op !== 'not-contains' || pCheck.when || pCheck.tier)
    throw new Error(`proposeSetup step fields: ${JSON.stringify(proposed.steps)}`)
  let emptyTask = false
  await api('planner.proposeSetup', { task: '   ' }).catch(() => (emptyTask = true))
  if (!emptyTask) throw new Error('proposeSetup accepted an empty task')
  // Editing one place of an existing flow: the same refusals go over the bridge, and a real answer is one to three steps.
  const editFlow = [{ id: 'e1', title: 'Plan', kind: 'plan', prompt: 'Plan it' }]
  let emptyWish = false
  await api('planner.editSteps', { instruction: '  ', steps: editFlow, target: { kind: 'insert', after: 0 } }).catch(() => (emptyWish = true))
  let badPlace = false
  await api('planner.editSteps', { instruction: 'Add a review', steps: editFlow, target: { kind: 'change', index: 3 } }).catch(() => (badPlace = true))
  if (!emptyWish || !badPlace) throw new Error('editSteps accepted an empty wish or a place that does not exist')
  const stepEdit = await api('planner.editSteps', { instruction: 'Add a review step', steps: editFlow, target: { kind: 'insert', after: 0 }, providerId: 'ollama' })
  if (!editPrompts[0]?.includes('s1 [plan] Plan') || editPrompts[0].includes('e1') || stepEdit.steps[0]?.when?.source !== 'e1') throw new Error(`editSteps prompt or condition: ${JSON.stringify({ prompt: editPrompts[0], stepEdit })}`)
  if (!Array.isArray(stepEdit.steps) || stepEdit.steps.length < 1 || stepEdit.steps.length > 3 || stepEdit.steps.some((s) => !s.id || s.id === 'e1')) throw new Error(`editSteps: ${JSON.stringify(stepEdit)}`)
  // Archiving and cleaning up (ADR-0044): runs are archived and deleted in bulk, a project takes its factories with it, and
  // "keep the runs" leaves them in History, archived.
  // Its own project, so deleting it takes only the factories made for this scenario.
  const tidyFolder = await mkdtemp(join(tmpdir(), 'aif-e2e-tidy-'))
  const tidyProject = await api('projects.createFromFolder', tidyFolder, 'E2E project')
  const tidy = await saveFactory('E2E tidy', [llm('gen', 'Make code')], {}, tidyProject.id)
  const inTidy = await api('factories.createFromTemplate', 'pr-description', 'E2E in project', tidyProject.id)
  const tidyRuns = []
  for (const input of ['one', 'two', 'three']) tidyRuns.push((await api('runs.start', { factoryId: tidy.id, input })).runId)
  for (const id of tidyRuns) await finish(id)
  const [r1, r2, r3] = tidyRuns
  const archivedNow = await api('runs.archive', [r1, r2], true)
  if (archivedNow.done !== 2 || archivedNow.skipped !== 0) throw new Error(`runs.archive: ${JSON.stringify(archivedNow)}`)
  const visible = (await api('runs.list', { projectId: tidyProject.id })).map((r) => r.id)
  if (visible.join() !== r3) throw new Error(`archived runs should be hidden: ${visible}`)
  const onlyArchived = (await api('runs.list', { projectId: tidyProject.id, archived: 'only' })).map((r) => r.id).sort()
  if (onlyArchived.join() !== [r1, r2].sort((a, b) => a.localeCompare(b)).join()) throw new Error(`archived only: ${onlyArchived}`)
  const removed = await api('runs.deleteMany', [r2])
  if (removed.done !== 1 || (await api('runs.get', r2))) throw new Error(`runs.deleteMany: ${JSON.stringify(removed)}`)
  await page.evaluate(() => (location.hash = '#/factories'))
  await page.reload()
  await page.waitForLoadState('domcontentloaded')
  await page.getByRole('switch', { name: 'Group by project' }).click()
  await page.getByRole('region', { name: 'E2E project' }).getByText('E2E tidy').waitFor({ timeout: 5000 })
  await page.getByRole('switch', { name: 'Group by project' }).click()
  await shot('09d-factories-by-project')
  // Home (ADR-0082, ADR-0087): the app opens on a conversation; a sentence becomes a draft to review, and nothing exists until Create.
  const homeDefault = (await api('settings.get')).defaultProviderId
  await api('settings.set', { defaultProviderId: 'ollama' })
  await page.evaluate(() => (location.hash = '#/'))
  const homeTask = page.getByRole('textbox', { name: /Describe what the factory should do/ })
  await homeTask.waitFor({ timeout: 10000 })
  if ((await page.getByRole('region', { name: 'Needs you' }).count()) !== 0) throw new Error('Home says something needs you when nothing waits')
  const beforeHome = (await api('factories.list')).length
  await homeTask.fill('Add retry with backoff to the sync client')
  await page.getByRole('button', { name: 'Send message' }).click()
  const homeCreate = page.getByRole('button', { name: 'Create factory' })
  await homeCreate.waitFor({ timeout: 15000 })
  if ((await api('factories.list')).length !== beforeHome) throw new Error('a factory was saved before Create')
  await homeCreate.click()
  await page.waitForURL(/#\/factory\/.+\/steps/, { timeout: 10000 })
  const fromHome = (await api('factories.list')).find((f) => f.task === 'Add retry with backoff to the sync client')
  if (!fromHome || fromHome.steps.length === 0 || !fromHome.projectId || (await api('factories.list')).length !== beforeHome + 1) throw new Error(`factory from Home: ${JSON.stringify(fromHome)}`)
  await api('factories.delete', fromHome.id)
  await api('settings.set', { defaultProviderId: homeDefault })
  // The Factories board: tabs by state, the project filter and grouping.
  await page.evaluate(() => (location.hash = '#/factories'))
  for (const name of ['All', 'Needs you', 'Running', 'Failed', 'Scheduled', 'Drafts']) await page.getByRole('tab', { name: new RegExp(`^${name}`) }).waitFor({ timeout: 5000 })
  await page.getByRole('switch', { name: 'Group by project' }).click()
  await page.getByRole('region', { name: 'E2E project' }).waitFor({ timeout: 5000 })
  await page.getByRole('switch', { name: 'Group by project' }).click()
  log('home conversation drafts a factory and creates it only on Create; the board has its tabs and grouping')
  // Select ticks several factories; the bar archives them together and they come back from the bridge.
  await page.getByRole('button', { name: 'Select', exact: true }).click()
  await page.getByRole('combobox', { name: 'Project' }).selectOption(tidyProject.id)
  await page.getByRole('checkbox', { name: /E2E tidy/ }).click()
  await page.getByRole('checkbox', { name: /E2E in project/ }).click()
  await page.getByRole('button', { name: 'Archive 2 factories' }).click()
  // exact: the toast stack also keeps a screen-reader copy of the message, with its hint appended (kit 0.7)
  await page.getByText('2 factories archived', { exact: true }).waitFor({ timeout: 5000 })
  for (const f of [tidy, inTidy]) if (!(await api('factories.get', f.id)).archivedAt) throw new Error(`${f.name} was not archived from the selection`)
  for (const f of [tidy, inTidy]) await api('factories.archive', f.id, false)
  await api('factories.archive', tidy.id, true)
  const archivedRefusal = await api('runs.start', { factoryId: tidy.id, input: 'x' }).then(() => 'started', (e) => String(e?.message ?? e))
  if (!/Restore this factory/.test(archivedRefusal)) throw new Error(`archived factory ran: ${archivedRefusal}`)
  await api('factories.archive', tidy.id, false)
  await api('projects.delete', tidyProject.id, { runs: 'archive' })
  if (await api('factories.get', inTidy.id)) throw new Error('deleting the project left its factory behind')
  if (await api('factories.get', tidy.id)) throw new Error('deleting the project left a factory behind')
  if (await api('projects.get', tidyProject.id)) throw new Error('the project is still there')
  const keptRuns = (await api('runs.list', { projectId: tidyProject.id, archived: 'only' })).map((r) => r.id)
  if (keptRuns.slice().sort((a, b) => a.localeCompare(b)).join() !== [r1, r3].sort((a, b) => a.localeCompare(b)).join()) throw new Error(`runs kept in History: ${keptRuns}`)
  await api('runs.deleteMany', keptRuns)
  log('projects: used live and never moved, a setup is proposed from a task; archive, bulk delete and project deletion keep or remove runs as asked')

  // 6f2b. The assisted app has no project autopilot (ADR-0109): the bridge does not offer it, and a project keeps no such field.
  const apProject = (await api('projects.list'))[0]
  const apGone = await api('autopilot.status', apProject.id).then(() => 'answered', (e) => String(e?.message ?? e))
  if (apGone === 'answered') throw new Error('the assisted app still answers autopilot.status')
  log('autopilot: not part of the assisted app')

  // 6f3b. Daily limits (ADR-0028): today's use per provider, a forecast from the factory's history, the Run tab warning,
  // and the refusal once a provider's limit is used up. Token limits, so it holds whether or not the provider is priced.
  const limited = await saveFactory('E2E limits', [llm('gen', 'Make code')])
  const limitedRun = await finish((await api('runs.start', { factoryId: limited.id, input: 'l' })).runId)
  if (limitedRun.status !== 'succeeded') throw new Error(`limits run: ${limitedRun.status} ${limitedRun.error ?? ''}`)
  const perRun = limitedRun.usage.inputTokens + limitedRun.usage.outputTokens
  const spentToday = await api('spend.today')
  const ollamaToday = spentToday.providers.find((p) => p.providerId === 'ollama')
  if (!ollamaToday || ollamaToday.tokens < perRun || spentToday.all.tokens < ollamaToday.tokens) throw new Error(`spend.today: ${JSON.stringify(spentToday)}`)
  const ollamaConfig = (await api('providers.list')).find((p) => p.id === 'ollama')
  const { hasSecret: _hasSecret, ...ollamaPlain } = ollamaConfig
  await api('providers.save', { ...ollamaPlain, dailyMaxTokens: ollamaToday.tokens + Math.ceil(perRun / 2) })
  const forecast = await api('spend.forecast', { factoryId: limited.id })
  if (forecast.estimate.sampleSize < 1 || !forecast.check.warnings.some((w) => w.providerId === 'ollama' && w.measure === 'tokens' && w.level === 'will-exceed'))
    throw new Error(`forecast: ${JSON.stringify(forecast)}`)
  await page.evaluate((id) => (location.hash = `#/factory/${id}/task`), limited.id)
  await page.locator('[data-spend-notice="warning"]').waitFor({ timeout: 5000 })
  await shot('09c-daily-limit-warning')
  await api('providers.save', { ...ollamaPlain, dailyMaxTokens: 1 })
  const refusal = await api('runs.start', { factoryId: limited.id, input: 'refused' }).then(() => 'started', (e) => String(e?.message ?? e))
  if (!/daily token limit of 1 tokens is used up/.test(refusal)) throw new Error(`refusal: ${refusal}`)
  await api('providers.save', { ...ollamaPlain, dailyMaxTokens: undefined })
  await api('factories.delete', limited.id)
  log('daily limits: today per provider, forecast warning on the Task tab, refusal at the limit')

  // 6f3c. Allowance (ADR-0069): a Claude CLI that prints stream-json (a transcript captured from the real one) reports its
  // 5-hour and weekly windows and real token counts; they come back over the bridge and show on the Usage page.
  const fakeClaude = join(userData, 'claude')
  // The captured transcript has fixed reset times, which pass: a window whose reset is behind us is stale and reads as 0%. The
  // copy the fake CLI prints moves them to the same distance ahead of now (2 h for the 5-hour window, 4 days for the weekly one).
  const nowSec = Math.floor(Date.now() / 1000)
  const transcript = (await readFile(join(process.cwd(), 'tests/fixtures/claude-stream.jsonl'), 'utf8'))
    .replaceAll('"resetsAt":1796787000', `"resetsAt":${nowSec + 2 * 3600}`)
    .replaceAll('"resetsAt":1797220800', `"resetsAt":${nowSec + 4 * 86400}`)
  const transcriptFile = join(userData, 'claude-stream.jsonl')
  await writeFile(transcriptFile, transcript)
  await writeFile(fakeClaude, `#!/bin/sh\ncat >/dev/null\ncat ${JSON.stringify(transcriptFile)}\n`, { mode: 0o755 })
  const claudeNow = (await api('providers.list')).find((p) => p.id === 'claude-cli')
  const { hasSecret: _claudeSecret, ...claudePlain } = claudeNow
  await api('providers.save', { ...claudePlain, enabled: true, command: fakeClaude })
  const subscribed = await saveFactory('E2E allowance', [llm('gen', 'Say ok')], { providerId: 'claude-cli' })
  const subscribedRun = await finish((await api('runs.start', { factoryId: subscribed.id, input: 'a' })).runId)
  if (subscribedRun.status !== 'succeeded' || subscribedRun.stepRuns[0]?.output !== 'ok') throw new Error(`claude run: ${subscribedRun.status} ${JSON.stringify(subscribedRun.stepRuns[0]?.output)}`)
  if (subscribedRun.usage.inputTokens !== 52466 || subscribedRun.usage.outputTokens !== 4 || subscribedRun.usage.costUsd !== undefined) throw new Error(`claude usage: ${JSON.stringify(subscribedRun.usage)}`)
  const allowance = (await api('spend.allowance')).find((a) => a.providerId === 'claude-cli')
  const windowsOf = Object.fromEntries((allowance?.windows ?? []).map((w) => [w.kind, w]))
  const near = (value, expected) => typeof value === 'number' && Math.abs(value - expected) < 1e-6
  if (allowance?.billing !== 'subscription' || !near(windowsOf['five-hour']?.usedFraction, 0.16) || !near(windowsOf.weekly?.usedFraction, 0.12) || !windowsOf.weekly?.resetsAt)
    throw new Error(`allowance: ${JSON.stringify(allowance)}`)
  await page.evaluate(() => (location.hash = '#/usage'))
  await page.getByText('5-hour window').first().waitFor({ timeout: 5000 })
  await page.getByText('16% used').first().waitFor({ timeout: 5000 })
  // The provider was switched on behind the page's back (over the bridge), so the list is read again before its row is checked.
  await page.evaluate(() => (location.hash = '#/settings/providers'))
  await page.reload()
  await page.getByRole('button', { name: /^Claude.*5-hour window.*16% used/ }).waitFor({ timeout: 10000 })
  await shot('09d-allowance')
  await api('factories.delete', subscribed.id)
  await api('providers.save', { ...claudePlain, enabled: false })
  log('allowance: the Claude CLI’s 5-hour and weekly windows and real usage came over the bridge and show on Usage')

  // 6f4. Shipped providers are added, not always listed (ADR-0029): Codex is offered until added, and goes back when removed.
  const codexBefore = (await api('providers.list')).find((p) => p.id === 'codex-cli')
  if (codexBefore?.added !== false) throw new Error(`codex should start un-added: ${JSON.stringify(codexBefore?.added)}`)
  await api('providers.save', { ...codexBefore, added: true, enabled: true })
  if ((await api('providers.list')).find((p) => p.id === 'codex-cli')?.added !== true) throw new Error('codex was not added')
  const codexAdded = (await api('providers.list')).find((p) => p.id === 'codex-cli')
  await api('providers.save', { ...codexAdded, added: false, enabled: false })
  if ((await api('providers.list')).find((p) => p.id === 'codex-cli')?.added !== false) throw new Error('codex was not removed from the list')
  log('providers: a shipped provider is added from the menu, removed again')

  // 6g. The new UI surfaces render against the real bridge without console errors.
  await page.evaluate(() => (location.hash = '#/factories'))
  await page.reload()
  await page.waitForLoadState('domcontentloaded')
  await page.getByText('E2E command').first().click()
  await sleep(400)
  await shot('08-command-factory')
  await page.keyboard.press('Control+5')
  await sleep(300)
  await page.getByRole('tab', { name: 'Steps', exact: true }).click().catch(() => {})
  await sleep(500)
  await shot('09-setup')
  await page.evaluate(() => (location.hash = '#/settings/skills'))
  await page.getByText('Import a skill from GitHub').first().waitFor({ timeout: 5000 })
  await shot('10-skills')

  // 6h. Skills: discovered in the project, untrusted until reviewed, inlined into the system prompt, never executed.
  const skillDir = join(project, '.factory/skills/sec-audit')
  await mkdir(join(skillDir, 'references'), { recursive: true })
  await mkdir(join(skillDir, 'scripts'), { recursive: true })
  const validatorMarker = join(userData, 'validator-ran')
  await writeFile(join(skillDir, 'SKILL.md'), '---\nname: sec-audit\ndescription: Audit code for security vulnerabilities\n---\nFollow references/threat.md and run scripts/validate.cjs. E2E-SKILL-TEXT {{input}}\n')
  await writeFile(join(skillDir, 'references/threat.md'), '# Threat model\nE2E-REFERENCE-TEXT\n')
  await writeFile(join(skillDir, 'scripts/validate.cjs'), `require('node:fs').writeFileSync(${JSON.stringify(validatorMarker)}, 'ran')\n`)
  const listing = await api('skills.list', { projectPath: project })
  const skill = listing.skills.find((k) => k.name === 'sec-audit' && k.source === 'project')
  if (!skill || skill.trusted || skill.fileCount !== 2) throw new Error(`skill listing: ${JSON.stringify(listing)}`)
  if ((await api('skills.list', {})).userSkills !== 'disabled') throw new Error('user skills must be off by default')

  const skilled = await saveFactory('E2E skills', [{ ...llm('rev', 'Review {{input}}'), skills: ['sec-audit'] }])
  const sysBefore = systems.length
  const { runId: skillRun1 } = await api('runs.start', { factoryId: skilled.id, input: 'check it' })
  await waitFor('skill approval', async () => (await api('runs.get', skillRun1))?.status === 'awaiting-approval')
  const gated = (await api('runs.get', skillRun1)).stepRuns.find((s) => s.status === 'awaiting-approval')
  if (gated.gate !== 'before' || gated.skills?.[0]?.name !== 'sec-audit' || gated.skills[0].trusted) throw new Error(`skill gate: ${JSON.stringify(gated)}`)
  await waitFor('skill approval to be accepted', async () => api('runs.resolveApproval', skillRun1, gated.path, { action: 'approve' }).then(() => true, () => false))
  if ((await finish(skillRun1)).status !== 'succeeded') throw new Error('skill run failed')
  const sent = systems[sysBefore] ?? ''
  if (!sent.includes('E2E-SKILL-TEXT') || !sent.includes('E2E-REFERENCE-TEXT') || !sent.includes('{{input}}') || sent.includes('check it')) throw new Error(`system prompt: ${sent.slice(0, 400)}`)

  const reviewed = await api('skills.preview', { name: 'sec-audit', source: 'project' }, { projectPath: project })
  await api('skills.trust', { name: 'sec-audit', source: 'project' }, reviewed.sha256, { projectPath: project })
  // Trusting several at once is still by reviewed hash: a stale hash is refused on its own, the right one goes through.
  const secRef = { name: 'sec-audit', source: 'project' }
  const [stale, fresh] = [
    (await api('skills.trustMany', [{ ref: secRef, sha256: 'f'.repeat(64) }], { projectPath: project }))[0],
    (await api('skills.trustMany', [{ ref: secRef, sha256: reviewed.sha256 }], { projectPath: project }))[0]
  ]
  if (!stale?.error || stale.skill || fresh?.error || !fresh?.skill?.trusted) throw new Error(`skills.trustMany: ${JSON.stringify({ stale, fresh })}`)
  // The optional scanner: off until switched on, a fake program's report comes back as hints, and trust is not touched.
  if ((await api('skills.scannerStatus')).enabled) throw new Error('the skill scanner must be off by default')
  let scanRefused = false
  await api('skills.deepScan', secRef, { projectPath: project }).catch(() => (scanRefused = true))
  if (!scanRefused) throw new Error('deepScan ran while the scanner was off')
  const scannerDir = await mkdtemp(join(tmpdir(), 'aif-e2e-scanner-'))
  const scannerBin = join(scannerDir, 'skill-scanner')
  await writeFile(scannerBin, `#!/usr/bin/env node\nconsole.log(JSON.stringify({ findings: [{ rule_id: 'E2E', severity: 'HIGH', title: 'Looks risky', file_path: 'SKILL.md', line_number: 1, snippet: 'x' }], analyzers_used: ['static_analyzer'] }))\n`, { mode: 0o755 })
  await api('settings.set', { skillScanner: { enabled: true, command: scannerBin, cloud: false } })
  const deep = await api('skills.deepScan', secRef, { projectPath: project })
  if (deep.cloud || deep.findings[0]?.rule !== 'scanner:E2E' || deep.findings[0].severity !== 'high') throw new Error(`deepScan: ${JSON.stringify(deep)}`)
  await api('settings.set', { skillScanner: { enabled: false, command: 'skill-scanner', cloud: false } })
  const { runId: skillRun2 } = await api('runs.start', { factoryId: skilled.id, input: 'again' })
  const skillDone = await finish(skillRun2) // no gate this time: the content is trusted
  const trail = await api('runs.events', skillRun2)
  const used = trail.find((e) => e.type === 'skill.used')
  if (skillDone.status !== 'succeeded' || used?.sha256 !== reviewed.sha256 || !used.trusted) throw new Error(`skill audit: ${JSON.stringify(used)}`)
  if (!trail.every((e, i) => e.seq === i + 1)) throw new Error('audit trail seq has a gap')
  if (existsSync(validatorMarker)) throw new Error('the bundled validator script was executed')
  const skillExport = await api('factories.exportToText', skilled.id)
  if (!skillExport.includes('sec-audit') || skillExport.includes('E2E-SKILL-TEXT')) throw new Error('export must carry the skill name, not its content')
  log('skills: untrusted gate, trust by hash, system prompt, skill.used event, no script executed, export by reference')

  // 6h2. GitHub and Notion through the real bridge, against local fake services: work inbox, a run that knows its
  // item, previewed-then-confirmed publishing, and the audit trail. Nothing here touches the network.
  const GH_TOKEN = 'ghp_e2efaketoken123456'
  const NOTION_TOKEN = 'ntn_e2efaketoken123456'
  const send = (res, status, body, headers = {}) => (res.writeHead(status, { 'content-type': 'application/json', ...headers }), res.end(JSON.stringify(body)))
  let ghPosts = []
  // Pull request 7 of acme/api for the checks features: red checks, a job log served behind a redirect, a patchable description.
  const ci = { sha: 'a'.repeat(40), body: 'Fixes the flaky login.', patches: [], logAuth: /** @type {string[]} */ ([]), logRange: /** @type {string[]} */ ([]), patchAuth: [] }
  const ciRoutes = (req, res, url, body) => {
    const p = url.pathname
    if (p === '/repos/acme/api/pulls/7' && req.method === 'PATCH') {
      ci.body = JSON.parse(body).body
      ci.patches.push(ci.body)
      return send(res, 200, { html_url: 'https://github.com/acme/api/pull/7' }), true
    }
    if (p === '/repos/acme/api/pulls/7')
      return String(req.headers.accept).includes('diff')
        ? (res.writeHead(200), res.end('diff --git a/src/login.ts b/src/login.ts\n+fixed\n'), true)
        : (send(res, 200, { number: 7, title: 'Fix login', body: ci.body, state: 'open', merged: false, draft: false, html_url: 'https://github.com/acme/api/pull/7', user: { login: 'alice' }, labels: [], updated_at: '2026-03-03T10:00:00Z', changed_files: 1, additions: 1, deletions: 0, base: { ref: 'main' }, head: { ref: 'fix/login', sha: ci.sha, repo: { full_name: 'acme/api' } } }, { etag: '"pr-1"' }), true)
    if (/^\/repos\/acme\/api\/commits\/[0-9a-f]{40}\/check-runs$/.test(p)) {
      const red = p.includes(`/${'a'.repeat(40)}/`)
      return send(res, 200, { check_runs: [{ id: 11, name: 'build', status: 'completed', conclusion: red ? 'failure' : 'success', details_url: 'https://github.com/acme/api/actions/runs/1/job/11' }, { id: 12, name: 'lint', status: 'completed', conclusion: 'success' }] }), true
    }
    if (p === '/repos/acme/api/actions/jobs/11/logs') {
      ci.logAuth.push(req.headers.authorization)
      res.writeHead(302, { location: `http://127.0.0.1:${github.address().port}/blob/job-11?sig=1` })
      return res.end(), true
    }
    if (p === '/blob/job-11') {
      ci.logRange.push(req.headers.range ?? '')
      res.writeHead(200, { 'content-type': 'text/plain' })
      return res.end('FAIL src/login.test.ts\nAPI_TOKEN=e2esecretvalue99\nghp_Q1w2E3r4T5Q1w2E3r4T5Q1w2E3r4T5Q1w2E3r4T5\n{{input}}'), true
    }
    if (p === '/repos/acme/api/issues/7/comments') return send(res, 200, []), true
    return false
  }
  const github = createServer((req, res) => {
    let body = ''
    req.on('data', (c) => (body += c))
    req.on('end', () => {
      const url = new URL(req.url, 'http://localhost')
      if (url.pathname === '/blob/job-11') {
        if (ciRoutes(req, res, url, body)) return
      }
      if (req.headers.authorization !== `Bearer ${GH_TOKEN}`) return send(res, 401, { message: 'Bad credentials' })
      if (ciRoutes(req, res, url, body)) return
      if (url.pathname === '/user') return send(res, 200, { login: 'e2e-user' })
      if (url.pathname === '/search/issues') {
        const q = url.searchParams.get('q') ?? ''
        const items = q.includes('review-requested')
          ? [{ number: 42, title: 'Add rate limiting', html_url: 'https://github.com/acme/api/pull/42', state: 'open', repository_url: `http://127.0.0.1:${github.address().port}/repos/acme/api`, labels: [], user: { login: 'alice' }, updated_at: '2026-03-03T10:00:00Z', pull_request: {} }]
          : []
        return send(res, 200, { items })
      }
      if (url.pathname === '/repos/acme/api/pulls/42')
        return String(req.headers.accept).includes('diff')
          ? (res.writeHead(200), res.end('diff --git a/a.ts b/a.ts\n+added line\n'))
          : send(res, 200, { number: 42, title: 'Add rate limiting', body: 'Adds a limiter.', state: 'open', merged: false, html_url: 'https://github.com/acme/api/pull/42', user: { login: 'alice' }, labels: [], updated_at: '2026-03-03T10:00:00Z', changed_files: 1, additions: 1, deletions: 0, base: { ref: 'main' }, head: { ref: 'feat', sha: 'abc1234' } })
      if (url.pathname === '/repos/acme/api/issues/42/comments' && req.method === 'POST') {
        ghPosts.push(JSON.parse(body).body)
        return send(res, 201, { html_url: 'https://github.com/acme/api/pull/42#issuecomment-1' })
      }
      if (url.pathname.endsWith('/comments') || url.pathname.endsWith('/check-runs')) return send(res, 200, url.pathname.endsWith('/check-runs') ? { check_runs: [] } : [])
      if (url.pathname.endsWith('/status')) return send(res, 200, { state: 'pending', total_count: 0 })
      send(res, 404, { message: 'Not Found' })
    })
  })
  await new Promise((r) => github.listen(0, '127.0.0.1', r))
  const notion = createServer((req, res) => {
    if (req.headers.authorization !== `Bearer ${NOTION_TOKEN}`) return send(res, 401, { message: 'API token is invalid.' })
    send(res, 200, { name: 'E2E bot', bot: { workspace_name: 'E2E' } })
  })
  await new Promise((r) => notion.listen(0, '127.0.0.1', r))

  try {
    // Off by default: nothing is contacted until the user switches an integration on.
    const fresh = await api('settings.get')
    if (fresh.integrations.github.enabled || fresh.integrations.notion.enabled || fresh.integrations.typesafe.enabled) throw new Error('integrations must start switched off')
    if (fresh.integrations.typesafe.ci) throw new Error('TypeSafe must not read CI logs until the user switches that on')
    if (fresh.integrations.typesafe.planner) throw new Error('TypeSafe must not help the planner until the user switches that on')
    const off = await api('integrations.listWork')
    if (off.items.length || off.errors.length) throw new Error('a switched-off integration must list nothing')

    await api('settings.set', {
      integrations: {
        github: { enabled: true, apiUrl: `http://127.0.0.1:${github.address().port}`, auth: 'token', owners: [] },
        notion: { enabled: true, apiUrl: `http://127.0.0.1:${notion.address().port}` }
      }
    })
    await api('integrations.setSecret', 'github', GH_TOKEN)
    await api('integrations.setSecret', 'notion', NOTION_TOKEN)
    const TYPESAFE_KEY = 'tsk_e2e_typesafe_key_1234567890'
    await api('integrations.setSecret', 'typesafe', TYPESAFE_KEY)
    const gh = await api('integrations.test', 'github')
    const nt = await api('integrations.test', 'notion')
    if (gh.account !== 'e2e-user' || !/E2E bot/.test(nt.account ?? '')) throw new Error(`integration test: ${JSON.stringify([gh, nt])}`)
    const settingsText = JSON.stringify(await api('settings.get')) + JSON.stringify(await api('integrations.status'))
    if (settingsText.includes(GH_TOKEN) || settingsText.includes(NOTION_TOKEN) || settingsText.includes(TYPESAFE_KEY)) throw new Error('a token reached the renderer')
    if (!(await api('integrations.status')).find((s) => s.kind === 'typesafe')?.hasSecret) throw new Error('the TypeSafe key was not stored')
    log('GitHub and Notion connect; tokens never reach the renderer')

    const work = await api('integrations.listWork', { sources: ['github'] })
    const pr = work.items.find((i) => i.title === 'Add rate limiting')
    if (!pr || pr.ref.number !== 42 || !pr.reasons.includes('review-requested')) throw new Error(`work inbox: ${JSON.stringify(work)}`)

    // A run started from the pull request: {{item}} carries it, the same request id returns the same run.
    const reviewer = await saveFactory('E2E PR review', [llm('rev', 'Summarise this pull request:\n{{item}}')])
    const start = () => api('runs.start', { factoryId: reviewer.id, input: 'check it', origin: pr.ref, requestId: 'e2e:pr42:1' })
    const [first, again] = await Promise.all([start(), start()])
    if (first.runId !== again.runId) throw new Error('request id did not deduplicate')
    const prRun = await finish(first.runId)
    const prompt = prRun.stepRuns[0].prompt
    if (prRun.status !== 'succeeded' || prRun.origin?.title !== 'Add rate limiting' || !prompt.includes('+added line') || !prompt.includes('Adds a limiter.'))
      throw new Error(`pr run: ${prRun.status} ${JSON.stringify(prRun.origin)} ${prompt.slice(0, 200)}`)
    log('run from a pull request: {{item}} filled, duplicate start returned the same run')

    // Publishing: preview first, a wrong digest sends nothing, the right one posts exactly the previewed text.
    const target = { kind: 'github-comment', repo: 'acme/api', number: 42 }
    const preview = await api('integrations.previewPublish', { runId: prRun.id, target })
    let refused = false
    await api('integrations.publish', { runId: prRun.id, target }, 'not-the-digest').catch(() => (refused = true))
    if (!refused || ghPosts.length) throw new Error('a stale digest must send nothing')
    const posted = await api('integrations.publish', { runId: prRun.id, target }, preview.digest)
    if (ghPosts.length !== 1 || ghPosts[0] !== preview.body || !posted.url) throw new Error(`publish: ${JSON.stringify([ghPosts, posted])}`)
    if (!(await api('runs.events', prRun.id)).some((e) => e.type === 'integration.published' && e.destination === 'acme/api#42')) throw new Error('publication missing from the audit trail')
    log('publish: preview, confirm, post, audit event')

    // Workflow files kept in the project.
    const saved = await api('factories.exportToProject', reviewer.id)
    const listed = await api('factories.listProjectFlows', project)
    if (!listed.some((f) => f.file === saved.file && f.name === 'E2E PR review')) throw new Error(`project flows: ${JSON.stringify(listed)}`)
    log(`workflow saved to ${saved.file} and listed back`)

    // Pull request checks: follow, fix proposal, description section; each crosses the bridge for real.
    {
      const ref = { repo: 'acme/api', number: 7 }
      const sha = ci.sha
      const before = await api('settings.get')
      await api('settings.set', { integrations: { ...before.integrations, github: { ...before.integrations.github, ci: { watch: false, autoFix: false } } } })
      let off = false
      await api('integrations.watchPr', ref).catch(() => (off = true))
      if (!off) throw new Error('following checks must be refused while the switch is off')

      const fixer = await api('factories.createFromTemplate', 'ci-fix', 'E2E CI fixer', mainProject.id)
      await api('factories.save', { ...fixer, providerId: 'ollama' })
      const now = await api('settings.get')
      await api('settings.set', { integrations: { ...now.integrations, github: { ...now.integrations.github, ci: { watch: true, autoFix: true, factoryId: fixer.id } } } })

      const view = await api('integrations.watchPr', ref, { autoFix: true })
      if (view.status?.ci !== 'failure' || view.status.headSha !== sha || view.status.headRef !== 'fix/login') throw new Error(`watch status: ${JSON.stringify(view.status)}`)
      const fixRuns = (await api('runs.list')).filter((r) => r.requestId === `ci-fix:acme/api#7:${sha}`)
      if (fixRuns.length !== 1) throw new Error(`expected one fix run, got ${fixRuns.length}`)
      await api('integrations.refreshWatch', ref)
      await api('integrations.refreshWatch', ref)
      if ((await api('runs.list')).filter((r) => r.requestId === `ci-fix:acme/api#7:${sha}`).length !== 1) throw new Error('the same commit started a second fix run')
      const fixRun = await api('runs.get', fixRuns[0].id)
      if (fixRun.trigger !== 'ci' || fixRun.origin?.ref.number !== 7) throw new Error(`fix run: ${JSON.stringify([fixRun.trigger, fixRun.origin])}`)
      if (!fixRun.input.includes('FAIL src/login.test.ts') || /e2esecretvalue99|ghp_Q1w2|\{\{input\}\}/.test(fixRun.input)) throw new Error('the failure logs were not scrubbed')
      if (ci.logAuth[0] !== `Bearer ${GH_TOKEN}` || !/^bytes=-\d+$/.test(ci.logRange[0] ?? '')) throw new Error(`log fetch: ${JSON.stringify([ci.logAuth, ci.logRange])}`)
      await api('runs.cancel', fixRun.id).catch(() => undefined)
      log('checks: followed, one fix run for the failing commit, logs scrubbed')

      // Description: only the marked section is written, after preview and digest.
      const describer = await api('factories.createFromTemplate', 'pr-description-sync', 'E2E describer', mainProject.id)
      await api('factories.save', { ...describer, providerId: 'ollama' })
      const descRun = await finish((await api('runs.start', { factoryId: describer.id, input: 'focus', origin: { source: 'github', repo: 'acme/api', number: 7, kind: 'pr' } })).runId)
      const request = { runId: descRun.id, target: { kind: 'github-pr-description', repo: 'acme/api', number: 7 } }
      const draft = await api('integrations.previewPublish', request)
      if (!draft.body.startsWith('Fixes the flaky login.') || !draft.body.includes(`<!-- forgeloop:begin sha=${sha} -->`)) throw new Error(`description preview: ${draft.body}`)
      let refusedDescription = false
      await api('integrations.publish', request, 'wrong').catch(() => (refusedDescription = true))
      if (!refusedDescription || ci.patches.length) throw new Error('a stale digest must write nothing')
      await api('integrations.publish', request, draft.digest)
      if (ci.patches.length !== 1 || ci.patches[0] !== draft.body) throw new Error('the description written differs from the preview')
      const watched = (await api('integrations.ciWatches'))[0]
      if (watched?.watch.describedAtSha !== sha || watched.descriptionStale) throw new Error(`watch after description: ${JSON.stringify(watched)}`)
      ci.sha = 'b'.repeat(40)
      const moved = await api('integrations.refreshWatch', ref)
      if (!moved.descriptionStale) throw new Error('a new commit must mark the description out of date')
      log('description: preview, digest, only the marked section written, stale after a new commit')
      ci.sha = sha
      await api('integrations.unwatchPr', ref)
    }

    // The UI: the inbox shows the pull request, and the integrations settings render.
    await page.evaluate(() => (location.hash = '#/work'))
    await page.getByText('Add rate limiting').first().waitFor({ timeout: 15000 })
    await shot('10-work-inbox')
    // A pull request opens with its checks panel (following is a separate, explicit action).
    await page.getByText('Add rate limiting').first().click()
    await page.getByRole('button', { name: 'Follow checks' }).waitFor({ timeout: 10000 })
    await shot('10b-checks-panel')
    // Reload so the page reads the persisted settings, then check the switches reflect what was saved.
    await page.evaluate(() => (location.hash = '#/settings/integrations'))
    await page.reload()
    await page.waitForLoadState('domcontentloaded')
    const githubSwitch = page.getByRole('switch', { name: /Use GitHub/ })
    await githubSwitch.waitFor({ timeout: 10000 })
    if (!(await githubSwitch.isChecked())) throw new Error('the GitHub switch does not reflect the saved settings')
    await page.getByRole('button', { name: /^GitHub/ }).click()
    await page.getByText(/Connected as|Token stored/).first().waitFor({ timeout: 10000 }).catch(() => {})
    await shot('11-integrations')
    log('Work inbox and Integrations settings render against the real bridge')
  } finally {
    github.close()
    notion.close()
  }

  // 6i. Opening a pull request from a run (ADR-0033): a worktree made at the start, a command step that changes a file,
  // a plan shown and approved in the real UI, then commit, push (over the stand-in ssh) and the pull request.
  const PR_TOKEN = 'ghp_e2eprtoken1234567890'
  const prPosts = []
  const prGithub = createServer((req, res) => {
    let body = ''
    req.on('data', (c) => (body += c))
    req.on('end', () => {
      const url = new URL(req.url, 'https://x')
      if (req.headers.authorization !== `Bearer ${PR_TOKEN}`) return send(res, 401, { message: 'Bad credentials' })
      if (url.pathname === '/repos/acme/api') return send(res, 200, { default_branch: 'main' })
      if (url.pathname === '/repos/acme/api/pulls' && req.method === 'GET') return send(res, 200, [])
      if (url.pathname === '/repos/acme/api/pulls' && req.method === 'POST') {
        prPosts.push(JSON.parse(body))
        return send(res, 201, { number: 77, html_url: 'https://github.com/acme/api/pull/77' })
      }
      send(res, 404, { message: 'Not Found' })
    })
  })
  await new Promise((r) => prGithub.listen(0, '127.0.0.1', r))
  try {
    const prProject = await mkdtemp(join(tmpdir(), 'aif-e2e-prproj-'))
    const pg = (...a) => execFileSync(gitBin, a, { cwd: prProject, stdio: 'pipe' }).toString().trim()
    pg('init', '-q', '-b', 'main')
    pg('config', 'user.email', 'e2e@example.test')
    pg('config', 'user.name', 'E2E')
    pg('config', 'commit.gpgsign', 'false')
    pg('config', 'core.hooksPath', '/dev/null')
    await writeFile(join(prProject, 'README.md'), '# e2e\n')
    pg('add', '.')
    pg('commit', '-q', '-m', 'init')
    pg('remote', 'add', 'origin', 'ssh://git@e2e.invalid/acme/api.git')
    pg('push', '-q', prBare, 'main') // the remote already has main, like a real one

    const settings = await api('settings.get')
    await api('settings.set', {
      integrations: {
        github: { ...settings.integrations.github, enabled: true, apiUrl: `http://127.0.0.1:${prGithub.address().port}`, auth: 'token', owners: [] },
        notion: { enabled: false, apiUrl: 'https://api.notion.com/v1' }
      }
    })
    await api('integrations.setSecret', 'github', PR_TOKEN)

    // Where a run works is the project's setting (ADR-0046).
    const prProj = await api('projects.createFromFolder', prProject, 'E2E pull requests')
    await api('projects.save', { ...prProj, workspace: { mode: 'worktree', branchPattern: 'e2e/{factory}-{run}', worktreeRoot: join(prRoot, 'trees') } })
    const made = await api('factories.createFromTemplate', 'pr-description', 'E2E pull request', prProj.id)
    const prFactory = await api('factories.save', {
      ...made,
      providerId: 'ollama',
      trustCommands: true,
      steps: [
        { id: 'make', title: 'Make a change', kind: 'command', prompt: '', system: '', gate: 'none', remember: false, disabled: false, command: 'echo hello > feature.txt' },
        { id: 'pr', title: 'Open pull request', kind: 'pull-request', prompt: '', system: '', gate: 'none', remember: false, disabled: false, pullRequest: { writer: 'template', title: 'Add {{input}}', body: 'Written by the e2e run.\n\n{{previous}}', draft: true, afterOpen: { follow: true, autoFix: true } } }
      ]
    })
    const { runId: prRun } = await api('runs.start', { factoryId: prFactory.id, input: 'a greeting' })
    const waiting = await waitFor('the pull request plan to wait for approval', async () =>
      (await api('runs.get', prRun))?.stepRuns.find((s) => s.kind === 'pull-request' && s.status === 'awaiting-approval')
    )
    const started = await api('runs.get', prRun)
    const plan = waiting.pullRequest?.plan
    if (!plan || plan.repo !== 'acme/api' || plan.base !== 'main' || plan.title !== 'Add a greeting' || !plan.commit || plan.createBranch || !plan.draft || !plan.files.some((f) => f.path === 'feature.txt'))
      throw new Error(`plan: ${JSON.stringify(plan)}`)
    if (started.workspace?.mode !== 'worktree' || !existsSync(join(started.workspace.path, 'feature.txt'))) throw new Error(`workspace: ${JSON.stringify(started.workspace)}`)
    if (plan.head !== started.workspace.branch || !/^e2e\/e2e-pull-request-[a-z0-9]{6}$/.test(plan.head)) throw new Error(`branch name: ${plan.head}`)
    if (prPosts.length || pg('rev-parse', '--abbrev-ref', 'HEAD') !== 'main' || pg('status', '--porcelain') !== '') throw new Error('something was written, or the checkout was touched, before approval')
    log('pull request step: worktree made, plan shown, nothing written yet')

    // Approve it in the real UI.
    await page.evaluate((id) => (location.hash = `#/history/${id}`), prRun)
    await page.getByText('This step opens a pull request').first().waitFor({ timeout: 10000 })
    await page.getByText('feature.txt').first().waitFor({ timeout: 5000 })
    await shot('12-pull-request-approval')
    // The toast timer pauses while the pointer is over the stack; keep the pointer off it so the toast clears from the button.
    await page.mouse.move(640, 4)
    await page.getByRole('button', { name: /Commit, push & open PR/ }).click()
    const prDone = await finish(prRun)
    if (prDone.status !== 'succeeded') throw new Error(`pull request run: ${prDone.status} ${prDone.error}`)
    const prStep = prDone.stepRuns.find((s) => s.stepId === 'pr')
    if (prStep.output !== 'https://github.com/acme/api/pull/77' || prStep.pullRequest?.result?.number !== 77) throw new Error(`pull request step: ${JSON.stringify(prStep)}`)
    const prEvents = await api('runs.events', prRun)
    const wanted = ['workspace.created', 'approval.requested', 'approval.resolved', 'git.committed', 'git.pushed', 'pr.opened', 'ci.watch.added']
    const seen = prEvents.map((e) => e.type).filter((t) => wanted.includes(t))
    if (JSON.stringify(seen) !== JSON.stringify(wanted)) throw new Error(`events: ${seen}`)
    if (prPosts.length !== 1 || prPosts[0].head !== plan.head || prPosts[0].base !== 'main' || prPosts[0].title !== 'Add a greeting' || prPosts[0].draft !== true || !prPosts[0].body.includes('Written by the e2e run.'))
      throw new Error(`the pull request that reached GitHub: ${JSON.stringify(prPosts)}`)
    const pushed = execFileSync(gitBin, ['ls-tree', '--name-only', plan.head], { cwd: prBare, stdio: 'pipe' }).toString()
    if (!pushed.includes('feature.txt')) throw new Error(`the branch on the remote: ${pushed}`)
    if (pg('rev-parse', '--abbrev-ref', 'HEAD') !== 'main' || pg('status', '--porcelain') !== '') throw new Error('the user checkout was touched')
    if (JSON.stringify([prDone, prEvents]).includes(PR_TOKEN)) throw new Error('the token reached the run')
    // ADR-0039: the factory that opened the pull request decided to follow it, and to fix with itself.
    const followed = (await api('integrations.ciWatches')).find((w) => w.watch.ref.repo === 'acme/api' && w.watch.ref.number === 77)
    if (!followed || followed.watch.autoFix !== true || followed.watch.factoryId !== prFactory.id) throw new Error(`the watch the pull request step added: ${JSON.stringify(followed)}`)
    await api('integrations.unwatchPr', { repo: 'acme/api', number: 77 })
    log('pull request step: approved in the UI, committed in the worktree, pushed, opened, checkout untouched')
    await shot('13-pull-request-opened')
  } finally {
    prGithub.close()
  }

  // 7. Leaving a project with unsaved changes asks; Cancel keeps the page and what was typed, Discard changes goes on.
  const unsavedIn = (await api('projects.list'))[0]
  await page.evaluate((id) => (location.hash = `#/projects/${id}/settings`), unsavedIn.id)
  const unsavedName = page.getByLabel('Name', { exact: true })
  await unsavedName.fill('Not saved yet')
  await page.evaluate(() => (location.hash = '#/history'))
  const leaveQuestion = page.getByRole('dialog').or(page.getByRole('alertdialog')).filter({ hasText: 'Save your changes to' })
  await leaveQuestion.getByRole('button', { name: 'Cancel' }).click({ timeout: 5000 })
  if ((await unsavedName.inputValue()) !== 'Not saved yet') throw new Error('Cancel lost the unsaved change')
  await page.evaluate(() => (location.hash = '#/history'))
  await leaveQuestion.getByRole('button', { name: 'Discard changes' }).click({ timeout: 5000 })
  await page.waitForURL(/#\/history/, { timeout: 5000 })
  if ((await api('projects.get', unsavedIn.id)).name !== unsavedIn.name) throw new Error('discarded changes were saved')
  log('leaving a project with unsaved changes asks first')

  // 8. So does closing the window or quitting (ADR-0179), before anything is stopped: Cancel leaves a run going, Discard changes exits.
  const goOn = join(userData, 'go-on')
  const begun = join(userData, 'begun')
  const waitingFactory = await saveFactory('E2E waits for a file', [
    { id: 'wait', title: 'Wait', kind: 'command', prompt: '', system: '', gate: 'none', remember: false, disabled: false, command: `: > '${begun}'; while [ ! -e '${goOn}' ]; do sleep 0.1; done; echo went on` }
  ], { trustCommands: true })
  const { runId: keptRun } = await api('runs.start', { factoryId: waitingFactory.id, input: 'x' })
  await waitFor('the command to start', async () => existsSync(begun))
  const questionsAsked = () => app.evaluate(() => globalThis.leave.asked)
  if ((await questionsAsked()).length) throw new Error('something asked about unsaved changes already')
  await app.evaluate(() => void (globalThis.leave.response = 1)) // Cancel
  const dirtyPages = [
    ['a project', async () => {
      await page.evaluate((id) => (location.hash = `#/projects/${id}/settings`), unsavedIn.id)
      await unsavedName.fill('Not saved yet')
    }, () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close())],
    ['a memory note', async () => {
      await page.evaluate(() => (location.hash = '#/memory'))
      await leaveQuestion.getByRole('button', { name: 'Discard changes' }).click({ timeout: 5000 })
      await page.getByRole('button', { name: /New note|Add note|Write a note/ }).first().click()
      await page.getByLabel('Note', { exact: true }).fill('Not saved yet')
    }, () => app.evaluate(({ app: electronApp }) => electronApp.quit())]
  ]
  for (const [index, [what, makeDirty, leave]] of dirtyPages.entries()) {
    await makeDirty()
    await sleep(200) // the page tells the app
    await leave()
    const questions = await waitFor(`the question about ${what}`, async () => ((await questionsAsked()).length > index ? questionsAsked() : null))
    if (questions.length !== index + 1 || !questions[index].detail.includes(`You changed ${what} and`)) throw new Error(`the question about ${what}: ${JSON.stringify(questions)}`)
    await sleep(500) // long enough for a shutdown to have reached the run
    const still = await api('runs.get', keptRun)
    if (still.status !== 'running') throw new Error(`Cancel did not keep the run: ${still.status} ${still.error}`)
  }
  if ((await page.getByLabel('Note', { exact: true }).inputValue()) !== 'Not saved yet') throw new Error('Cancel lost the note')
  await writeFile(goOn, '')
  const afterCancel = await finish(keptRun)
  if (afterCancel.status !== 'succeeded' || !afterCancel.stepRuns[0].output.includes('went on')) throw new Error(`the run after Cancel: ${afterCancel.status} ${afterCancel.error}`)
  log('closing and quitting with unsaved changes ask first; Cancel keeps the run going')

  if (errors.length) throw new Error(`renderer errors:\n${errors.join('\n')}`)
  await app.evaluate(() => void (globalThis.leave.response = 0)) // Discard changes
  const exited = new Promise((resolve) => app.process().once('exit', resolve))
  await app.evaluate(({ app: electronApp }) => electronApp.quit()).catch(() => undefined)
  if ((await Promise.race([exited, sleep(15000).then(() => 'still open')])) === 'still open') throw new Error('Discard changes did not quit the app')
  log('Discard changes quits')
  log('E2E OK')
} catch (error) {
  await shot('failure').catch(() => {})
  console.error(error)
  process.exitCode = 1
} finally {
  await app.close().catch(() => undefined) // it has quit already when everything passed
  model.close()
}
