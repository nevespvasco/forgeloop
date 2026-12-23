// End-to-end smoke test of the Autopilot edition (ADR-0093): launches the built app in Electron and drives the real UI and the real
// services over its own bridge. Run with `npm run e2e:autopilot` (needs a display or xvfb-run). No model, no network.
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { _electron as electron } from 'playwright-core'

const gitBin = (process.env.PATH ?? '').split(delimiter).map((dir) => join(dir, 'git')).find((file) => existsSync(file)) ?? 'git'
const log = (m) => console.log(`• ${m}`)
const fail = (m) => {
  throw new Error(m)
}

const userData = await mkdtemp(join(tmpdir(), 'autopilot-e2e-data-'))
const project = await mkdtemp(join(tmpdir(), 'autopilot-e2e-proj-'))
const git = (...args) => execFileSync(gitBin, args, { cwd: project, env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } })
git('init', '-q', '-b', 'main')
await writeFile(join(project, 'package.json'), JSON.stringify({ name: 'demo', scripts: { test: 'echo ok', lint: 'echo lint', 'test:e2e': 'playwright test', 'test:e2e:mobile': 'playwright test --project=mobile' } }))
await writeFile(join(project, '.env'), 'DATABASE_URL=postgres://localhost/dev\nPORT=3000\n')
git('add', '-A')
git('commit', '-q', '-m', 'init')

const packaged = process.env.E2E_EXECUTABLE
const open = () => electron.launch({
  ...(packaged ? { executablePath: packaged } : {}),
  args: [...(packaged ? [] : ['src/editions/autopilot/dev-app']), `--user-data-dir=${userData}`, '--no-sandbox'],
  cwd: process.cwd(),
  env: { ...process.env, FORGELOOP_DISABLE_UPDATES: '1' }
})
const app = await open()
let second
// The question about unsaved edits is a native dialog: it is answered here, and counted. "Cancel" unless a check says otherwise.
await app.evaluate(({ dialog }) => {
  globalThis.leave = { asked: [], response: 1 }
  dialog.showMessageBox = async (...args) => {
    globalThis.leave.asked.push(args.at(-1))
    return { response: globalThis.leave.response, checkboxChecked: false }
  }
})
const page = await app.firstWindow()
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
await page.waitForLoadState('domcontentloaded')

try {
  // 1. Its own bridge, and only its own: the assisted app's bridge is not exposed here.
  const surface = await page.evaluate(() => ({ autopilot: typeof window.autopilot, factory: typeof window.factory }))
  if (surface.autopilot !== 'object' || surface.factory !== 'undefined') fail(`unexpected bridges: ${JSON.stringify(surface)}`)
  const info = await page.evaluate(() => window.autopilot.app.info())
  if (!info.dataDir.startsWith(userData)) fail('not using the isolated data folder')
  log(`Forgeloop Autopilot ${info.version}: own bridge, isolated data folder`)

  // 2. The Work screen renders against the real services, empty.
  await page.getByRole('heading', { name: 'Work', exact: true }).waitFor()
  await page.getByText('No projects yet').waitFor()
  // A new installation is told what is missing, each line with the button that goes there.
  await page.getByRole('button', { name: 'Set up GitHub' }).click()
  await page.getByRole('dialog', { name: 'GitHub' }).waitFor()
  if ((await page.evaluate(() => window.autopilot.settings.get())).integrations.github.enabled) fail('opening an integration switched it on')
  await page.getByRole('dialog', { name: 'GitHub' }).getByRole('button', { name: 'Close' }).last().click()
  await page.getByRole('navigation').getByRole('button', { name: /^Work/ }).click()
  await page.getByText('No projects yet').waitFor()
  log('Work: empty state, and its steps lead to the place that does them')

  // 3. A project, its defaults, and the rule that stops autonomy being switched on before the setup is done.
  const card = await page.evaluate((path) => window.autopilot.setup.addProject(path), project)
  const config = await page.evaluate((id) => window.autopilot.setup.get(id), card.id)
  if (config.enabled || !config.prodBranches.includes('main') || config.prodBranches.includes(config.integrationBranch)) fail(`bad defaults: ${JSON.stringify(config)}`)
  const refused = await page.evaluate((id) => window.autopilot.work.setProjectEnabled(id, true).then(() => 'switched on', (e) => String(e.message ?? e)), card.id)
  if (refused === 'switched on') fail('autonomy switched on without a setup')
  log('project: safe defaults, switching on refused until the setup is done')

  // 4. Commands and environment come from the project; the environment reports names, never values.
  const commands = await page.evaluate((id) => window.autopilot.setup.commands(id), card.id)
  if (commands.source !== 'package.json') fail(`commands not detected: ${JSON.stringify(commands)}`)
  // The changed end-to-end specs go to the plainest listed end-to-end script (ADR-0156).
  if (commands.changedSpecs !== 'npm run test:e2e -- <changed specs>') fail(`changed specs script: ${JSON.stringify(commands)}`)
  const env = await page.evaluate((id) => window.autopilot.setup.env(id), card.id)
  const text = JSON.stringify(env)
  if (!env.present.includes('DATABASE_URL') || text.includes('postgres://')) fail(`environment view is wrong or leaks a value: ${text}`)
  log('commands detected; environment shows key names only')

  // 4b. A task's app (ADR-0134): the setup refuses an address off this computer, and a task without a worktree says why it cannot run.
  const offMachine = await page.evaluate(async (id) => {
    const c = await window.autopilot.setup.get(id)
    return window.autopilot.setup.save(id, { ...c, app: { command: 'npm run dev', url: 'http://example.com:5173' } }).then(() => 'saved', (e) => String(e.message ?? e))
  }, card.id)
  if (offMachine === 'saved') fail('an app address off this computer was saved')
  const appView = await page.evaluate((id) => window.autopilot.taskApp.status(id, 'NOPE-1'), card.id)
  if (appView.state !== 'unavailable' || !appView.detail) fail(`task app without a command or worktree: ${JSON.stringify(appView)}`)
  log("a task's app: off-machine address refused, a task without a worktree says why")

  // 5. The integration branch can be created in one step, and then exists.
  const before = await page.evaluate((id) => window.autopilot.setup.branches(id), card.id)
  if (before.includes('develop')) fail('develop should not exist yet')
  const after = await page.evaluate((id) => window.autopilot.setup.createIntegrationBranch(id, 'develop'), card.id)
  if (!after.includes('develop')) fail('integration branch not created')
  log('integration branch created from the setup')

  // 6. The UI: the project is listed, its setup opens, pause works and shows.
  await page.getByRole('button', { name: 'Projects', exact: true }).click()
  await page.getByRole('heading', { name: 'Projects', exact: true }).waitFor()
  // The list of projects is next to the one that is open.
  await page.getByRole('button', { name: `Set up ${card.name}` }).click()
  await page.getByRole('heading', { name: card.name, exact: true }).waitFor()
  await page.getByText('Where tasks come from').waitFor()
  // The drawing of a task's way comes from the project's own settings, and each place opens the part that decides it.
  const way = page.getByRole('list', { name: 'The way of a task through this project' })
  await way.getByRole('button', { name: /^Production Never touched: .*main/ }).click()
  await page.getByRole('tab', { name: 'Branches and merge', selected: true }).waitFor()
  await page.getByRole('button', { name: 'Pause autonomy' }).click()
  await page.getByRole('button', { name: 'Resume autonomy' }).waitFor()
  if ((await page.evaluate(() => window.autopilot.autonomy.paused())) !== true) fail('pause did not reach the services')
  await page.getByRole('button', { name: 'Resume autonomy' }).click()
  log('Projects setup opens; pause and resume cross the bridge')

  // 7. Settings and Usage render with real data.
  await page.getByRole('button', { name: 'Usage', exact: true }).click()
  await page.getByRole('heading', { name: 'Usage', exact: true }).waitFor()
  const history = await page.evaluate(() => window.autopilot.work.usage())
  if (history.days.length !== 30 || history.all.costUsd.length !== 30) fail(`usage history has the wrong shape: ${JSON.stringify(history).slice(0, 300)}`)
  // A fresh app has spent nothing: the screen says so instead of drawing empty charts.
  await page.getByText('Nothing was spent in the last 30 days').waitFor()
  await page.getByText('Allowance windows').waitFor()
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await page.getByRole('tab', { name: 'Integrations' }).click()
  await page.getByText('Tasks assigned to you, and their states.').waitFor()
  log('Usage (history over the bridge, empty state) and Settings render')

  // 8. Hardening survived the shell split: nothing can be reached from the page that is not on the table.
  const denied = await page.evaluate(() => window.autopilot.app.__proto__ === undefined || typeof window.autopilot.app.openAnything)
  if (denied === 'function') fail('an unlisted method is on the bridge')

  // 9. Closing the window or quitting with unsaved edits asks first (ADR-0179): Cancel keeps the app and what was typed, Discard changes exits.
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
  const questionsAsked = () => app.evaluate(() => globalThis.leave.asked)
  const closeWindow = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close())
  const quit = () => app.evaluate(({ app: electronApp }) => electronApp.quit())
  if ((await questionsAsked()).length) fail('something asked about unsaved changes already')
  const command = page.getByLabel('Command that starts the app')
  const token = page.getByRole('dialog', { name: 'GitHub' }).getByLabel('Token', { exact: true })
  const key = page.getByRole('dialog', { name: 'Your own provider' }).getByLabel('API key', { exact: true })
  const attempts = [
    ['an integration', token, closeWindow, async () => {
      await page.getByRole('button', { name: 'Set up GitHub' }).click()
      await token.fill('not-saved-yet')
    }],
    ['a provider', key, quit, async () => {
      await page.getByRole('dialog', { name: 'GitHub' }).getByRole('button', { name: 'Close' }).last().click()
      await page.getByRole('tab', { name: 'Providers' }).click()
      await page.getByRole('button', { name: 'Set up: OpenAI-compatible API' }).click()
      await key.fill('not-saved-yet')
    }],
    ['a project', command, closeWindow, async () => {
      await page.getByRole('dialog', { name: 'Your own provider' }).getByRole('button', { name: 'Cancel' }).click()
      await page.getByRole('button', { name: 'Projects', exact: true }).click()
      await page.getByRole('button', { name: `Set up ${card.name}` }).click()
      await page.getByRole('tab', { name: 'Environment' }).click()
      await command.fill('not-saved-yet')
    }],
    ['a project', command, quit, async () => undefined]
  ]
  for (const [index, [what, field, leave, makeDirty]] of attempts.entries()) {
    await makeDirty()
    await sleep(200) // the page tells the app
    await leave()
    for (let i = 0; i < 50 && (await questionsAsked()).length <= index; i++) await sleep(100)
    const questions = await questionsAsked()
    if (questions.length !== index + 1 || !questions[index].detail.includes(`You changed ${what} and have`)) fail(`the question about ${what}: ${JSON.stringify(questions)}`)
    await sleep(300) // long enough for a close that was not held back
    if ((await field.inputValue()) !== 'not-saved-yet') fail(`Cancel lost what was typed in ${what}`)
  }
  if ((await page.evaluate((id) => window.autopilot.setup.get(id), card.id)).app?.command) fail('an unsaved change was saved')
  log('closing and quitting with unsaved changes ask first; Cancel keeps the app and the edits')

  if (errors.length) fail(`page errors:\n${errors.join('\n')}`)
  await app.evaluate(() => void (globalThis.leave.response = 0)) // Discard changes
  const exited = new Promise((resolve) => app.process().once('exit', resolve))
  await quit().catch(() => undefined)
  if ((await Promise.race([exited, sleep(15000).then(() => 'still open')])) === 'still open') fail('Discard changes did not quit the app')
  log('Discard changes quits')

  // 9. A task whose run is on disk (ADR-0180): the list filters by group, and a press on a card shows what that step was told, ran and answered.
  const editionFile = join(info.dataDir, 'edition.json')
  const edition = JSON.parse(await readFile(editionFile, 'utf8'))
  edition.tasks = [{ projectId: card.id, taskId: 'E2E-1', title: 'A task with a run', phase: 'blocked', reason: 'The checks failed.', runId: 'run_e2e', blockedAt: Date.now(), updatedAt: Date.now() }]
  await writeFile(editionFile, JSON.stringify(edition))
  const at = Date.now() - 60_000
  const implement = {
    path: 'implement', stepId: 'implement', title: 'Implement the task', kind: 'generate', status: 'failed', startedAt: at, finishedAt: at + 30_000, model: 'a-model',
    prompt: 'E2E PROMPT', systemPrompt: 'E2E INSTRUCTIONS', output: 'E2E ANSWER <b>not markup</b>',
    toolCalls: [{ id: 't1', title: 'npm test', kind: 'execute', status: 'failed', input: 'npm test', output: 'E2E OUTPUT' }]
  }
  const stored = {
    id: 'run_e2e', factoryId: 'f_e2e', factoryName: 'Task', input: 'Do it', status: 'failed', trigger: 'autopilot', startedAt: at, finishedAt: at + 30_000, stepRuns: [implement],
    usage: { inputTokens: 1, outputTokens: 1 }, factory: { id: 'f_e2e', name: 'Task', steps: [{ id: 'implement', title: 'Implement the task', kind: 'generate' }] }
  }
  await mkdir(join(info.dataDir, 'runs', stored.id), { recursive: true })
  await writeFile(join(info.dataDir, 'runs', stored.id, 'run.json'), JSON.stringify(stored))
  await writeFile(join(info.dataDir, 'runs', stored.id, 'events.jsonl'), '')
  second = await open()
  const work = await second.firstWindow()
  work.on('pageerror', (e) => errors.push(e.message))
  await work.locator('[data-node-id="implement"] [data-node-card]').click()
  const steps = work.getByRole('tabpanel', { name: 'Step by step' })
  await steps.getByRole('heading', { name: 'Implement the task' }).waitFor()
  for (const text of ['E2E PROMPT', 'E2E INSTRUCTIONS', 'E2E ANSWER <b>not markup</b>']) await steps.getByText(text, { exact: true }).waitFor()
  await steps.getByRole('button', { name: /npm test/ }).click()
  await steps.getByText('E2E OUTPUT', { exact: true }).waitFor()
  const filter = work.getByRole('group', { name: 'Show' })
  await filter.getByRole('button', { name: /^Done/ }).click()
  await work.getByText('No task here now.').waitFor()
  await filter.getByRole('button', { name: /^Needs you/ }).click()
  await work.getByRole('button', { name: /A task with a run/ }).first().waitFor()
  if (errors.length) fail(`page errors:\n${errors.join('\n')}`)
  log('a stored run: a card opens its prompt, instructions, answer and commands; the list filters by group')
  console.log('• AUTOPILOT E2E OK')
} finally {
  await app.close().catch(() => undefined)
  await second?.close().catch(() => undefined)
  await rm(userData, { recursive: true, force: true })
  await rm(project, { recursive: true, force: true })
}
