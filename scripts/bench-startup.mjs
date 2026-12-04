// Startup benchmark: seeds a run history, launches the built app several times and reports how long it takes to
// show the UI and to answer the first history request. Run with `npm run bench:startup` (needs a display).
//
//   BENCH_EXECUTABLE=/path/to/forgeloop node scripts/bench-startup.mjs   (optional: a packaged app)
//   node scripts/bench-startup.mjs [--runs 5] [--history 300] [--output-kb 50] [--electron-arg=--some-switch ...]
//
// It also reports the memory of every process once the window has been idle for a few seconds. `--electron-arg`
// passes extra switches to Electron, to try a Chromium flag without changing the code.
//
// The first launch happens on a history written the way versions before `summary.json` wrote it, so it measures the
// one-time backfill; the following launches are the steady state users see every day.
import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron } from 'playwright-core'

// BENCH_EXECUTABLE points at a packaged app (release/linux-unpacked/forgeloop, an AppImage...) to measure the real
// bundle instead of `electron .` on the working tree.
const EXECUTABLE = process.env.BENCH_EXECUTABLE
// The scripts pass --no-sandbox like the e2e does; BENCH_SANDBOX=1 leaves the Chromium sandbox on, as for a user.
const SANDBOX_ARGS = process.env.BENCH_SANDBOX ? [] : ['--no-sandbox']

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`)
  return i > 0 ? Number(process.argv[i + 1]) : fallback
}
const RUNS = arg('runs', 5)
const HISTORY = arg('history', 300)
const OUTPUT_KB = arg('output-kb', 50)
const EXTRA_ARGS = process.argv.filter((a) => a.startsWith('--electron-arg=')).map((a) => a.slice('--electron-arg='.length))

const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]
const fmt = (xs, unit = 'ms') => `median ${median(xs).toFixed(0)} ${unit}  (min ${Math.min(...xs).toFixed(0)}, max ${Math.max(...xs).toFixed(0)})`

async function seed(userData) {
  const runs = join(userData, 'data', 'runs')
  const output = 'x'.repeat(OUTPUT_KB * 1024)
  const factory = { id: 'bench', name: 'Bench', description: '', steps: [], createdAt: 0, updatedAt: 0, pinned: false }
  for (let i = 1; i <= HISTORY; i++) {
    const id = `run_bench_${String(i).padStart(5, '0')}`
    await mkdir(join(runs, id), { recursive: true })
    const run = {
      id, factoryId: 'bench', factoryName: 'Bench', input: `task ${i}`, status: 'succeeded', startedAt: 1_700_000_000_000 + i * 60_000,
      finishedAt: 1_700_000_000_000 + i * 60_000 + 5_000, usage: { inputTokens: 100, outputTokens: 200 }, factory,
      stepRuns: [{ path: 'a', stepId: 'a', title: 'Plan', kind: 'plan', status: 'succeeded', output, providerId: 'ollama', providerName: 'Ollama' }]
    }
    await writeFile(join(runs, id, 'run.json'), JSON.stringify(run, null, 2))
  }
}

async function launch(userData) {
  const t0 = performance.now()
  const app = await electron.launch({ ...(EXECUTABLE ? { executablePath: EXECUTABLE } : {}), args: [...(EXECUTABLE ? [] : ['.']), `--user-data-dir=${userData}`, ...SANDBOX_ARGS, ...EXTRA_ARGS], cwd: process.cwd(), env: { ...process.env, FORGELOOP_DISABLE_UPDATES: '1' } })
  try {
    const page = await app.firstWindow()
    await page.waitForSelector('#root .app', { timeout: 60_000 })
    const shown = performance.now() - t0
    // First answer from the main process: it waits for crash recovery, so this is "history is usable".
    const history = await page.evaluate(async () => {
      const t = performance.now()
      const rows = await window.factory.runs.list({ limit: 200 })
      return { ms: performance.now() - t, rows: rows.length }
    })
    const usable = performance.now() - t0
    const paint = await page.evaluate(() => performance.getEntriesByName('first-contentful-paint')[0]?.startTime ?? null)
    const sizes = await page.evaluate(() => performance.getEntriesByType('resource').reduce((n, r) => n + (r.transferSize || r.encodedBodySize || 0), 0))
    // Memory once things have settled: working set per process, in MB.
    await new Promise((r) => setTimeout(r, 4000))
    const metrics = await app.evaluate(({ app: electronApp }) => electronApp.getAppMetrics().map((m) => ({ type: m.type, name: m.name ?? '', ws: m.memory.workingSetSize })))
    return { shown, usable, firstList: history.ms, rows: history.rows, fcp: paint, resourceBytes: sizes, metrics }
  } finally {
    await app.close()
  }
}

const base = await mkdtemp(join(tmpdir(), 'forgeloop-bench-'))
try {
  const template = join(base, 'template')
  await seed(template)
  console.log(`history: ${HISTORY} runs x ~${OUTPUT_KB} KB output, ${RUNS} launches per case\n`)

  // Case 1: the first launch on a history without summary.json (what an upgrade does once).
  const legacy = join(base, 'legacy')
  await cp(template, legacy, { recursive: true })
  const first = await launch(legacy)
  console.log(`first launch on a legacy history (one-time backfill): shown ${first.shown.toFixed(0)} ms, history usable ${first.usable.toFixed(0)} ms, rows ${first.rows}`)

  // Case 2: steady state. The `legacy` folder now has summaries, so every launch from here reads only those.
  const results = []
  for (let i = 0; i < RUNS; i++) results.push(await launch(legacy))
  console.log('\nsteady state')
  console.log(`  window content shown   ${fmt(results.map((r) => r.shown))}`)
  console.log(`  history usable         ${fmt(results.map((r) => r.usable))}`)
  console.log(`  first runs.list call   ${fmt(results.map((r) => r.firstList))}`)
  const fcps = results.map((r) => r.fcp).filter((x) => x !== null)
  if (fcps.length) console.log(`  first contentful paint ${fmt(fcps)}  (renderer clock)`)
  console.log(`  rows returned          ${results[0].rows}`)

  // Memory: median of the per-launch totals, then the breakdown of the last launch.
  const total = (r, key) => r.metrics.reduce((n, m) => n + m[key], 0) / 1024
  console.log('\nmemory after 4 s idle (all processes)')
  console.log(`  working set total      ${fmt(results.map((r) => total(r, 'ws')), 'MB')}`)
  console.log('  processes (last launch):')
  for (const m of results.at(-1).metrics.sort((a, b) => b.ws - a.ws)) console.log(`    ${String(Math.round(m.ws / 1024)).padStart(5)} MB  ${m.type}${m.name ? ' (' + m.name + ')' : ''}`)
} finally {
  await rm(base, { recursive: true, force: true })
}
