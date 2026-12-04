// Streaming benchmark: a fake model streams a long Markdown answer through the real app while the run page is open;
// the renderer records long tasks and frames. Run with `npm run bench:streaming` (needs a display).
//
//   node scripts/bench-streaming.mjs [--kb 300] [--steps 3] [--runs 3] [--burst 16] [--profile]
//
// `--burst` is how many 24-character chunks the fake model sends every 2 ms (16 is about 190 KB/s: far faster than a
// real model, so differences show up). Besides long tasks and frames it reports the renderer's CPU time from the
// DevTools protocol, which is the number that matters for battery and fan noise.
import { createServer } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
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
const KB = arg('kb', 300)
const STEPS = arg('steps', 3)
const RUNS = arg('runs', 3)
const BURST = arg('burst', 16)
const PROFILE = process.argv.includes('--profile') // print where the renderer's script time goes (first run only)
const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]

// Realistic model output: headings, paragraphs with inline markup, lists and code fences, split into small chunks.
function answer(kb) {
  const parts = []
  for (let n = 1; parts.join('').length < kb * 1024; n++) {
    parts.push(`## Section ${n}\n\nThis is a paragraph with **bold text**, \`inline code\` and a [link](https://example.com/${n}) that keeps the parser busy.\n\n`)
    parts.push(`- first point of section ${n}\n- second point with \`code\`\n- third point\n\n`)
    parts.push('```ts\nexport function example(a: number, b: number) {\n  return a + b\n}\n```\n\n')
  }
  return parts.join('')
}
const TEXT = answer(KB)
const CHUNK = 24

const model = createServer((req, res) => {
  req.resume()
  req.on('end', () => {
    res.writeHead(200)
    let i = 0
    const timer = setInterval(() => {
      for (let k = 0; k < BURST && i < TEXT.length; k++, i += CHUNK) {
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: TEXT.slice(i, i + CHUNK) } }] })}\n\n`)
      }
      if (i >= TEXT.length) {
        clearInterval(timer)
        res.end('data: [DONE]\n\n')
      }
    }, 2)
  })
})
await new Promise((r) => model.listen(0, '127.0.0.1', r))
const modelUrl = `http://127.0.0.1:${model.address().port}/v1`

async function once() {
  const userData = await mkdtemp(join(tmpdir(), 'forgeloop-bench-'))
  const app = await electron.launch({ ...(EXECUTABLE ? { executablePath: EXECUTABLE } : {}), args: [...(EXECUTABLE ? [] : ['.']), `--user-data-dir=${userData}`, ...SANDBOX_ARGS], cwd: process.cwd(), env: { ...process.env, FORGELOOP_DISABLE_UPDATES: '1' } })
  try {
    const page = await app.firstWindow()
    await page.waitForSelector('#root .app', { timeout: 60_000 })
    const api = (method, ...args) => page.evaluate(([m, a]) => m.split('.').reduce((o, k) => o[k], window.factory)(...a), [method, args])
    // Hermetic: only the fake server may answer. Without this the app picks the first ready provider, which on a
    // developer machine is the real `claude` CLI (a real, billed call that also makes the numbers meaningless).
    const providers = await api('providers.list')
    for (const p of providers) if (p.id !== 'ollama' && p.enabled) await api('providers.save', { ...p, enabled: false })
    const ollama = providers.find((p) => p.id === 'ollama')
    await api('providers.save', { ...ollama, enabled: true, baseUrl: modelUrl, defaultModel: 'fake' })
    const created = await api('factories.createFromTemplate', 'pr-description', 'Stream bench')
    const steps = Array.from({ length: STEPS }, (_, i) => ({ ...created.steps[0], id: `s${i}`, title: `Step ${i + 1}`, kind: 'generate', prompt: 'write it' }))
    const factory = await api('factories.save', { ...created, providerId: 'ollama', model: 'fake', steps })

    const cdp = await page.context().newCDPSession(page)
    await cdp.send('Performance.enable')
    if (PROFILE) {
      await cdp.send('Profiler.enable')
      await cdp.send('Profiler.setSamplingInterval', { interval: 200 })
      await cdp.send('Profiler.start')
    }
    const mainBefore = await app.evaluate(() => process.cpuUsage())
    const before = Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]))
    await page.evaluate(() => {
      window.__bench = { long: [], frames: 0, start: performance.now() }
      new PerformanceObserver((list) => window.__bench.long.push(...list.getEntries().map((e) => e.duration))).observe({ type: 'longtask', buffered: true })
      const tick = () => { window.__bench.frames++; requestAnimationFrame(tick) }
      requestAnimationFrame(tick)
    })
    const { runId } = await api('runs.start', { factoryId: factory.id, input: 'go' })
    await page.evaluate(([id, run]) => (location.hash = `#/factory/${id}/run/${run}`), [factory.id, runId])
    const t0 = Date.now()
    for (;;) {
      const run = await api('runs.get', runId)
      if (run && !['running', 'awaiting-approval'].includes(run.status)) break
      if (Date.now() - t0 > 120_000) throw new Error('run did not finish')
      await new Promise((r) => setTimeout(r, 200))
    }
    const seconds = (Date.now() - t0) / 1000
    const finished = await api('runs.get', runId)
    const used = finished.stepRuns.filter((st) => st.kind === 'generate')
    // Refuse to report numbers for a run the fake model did not produce.
    if (finished.status !== 'succeeded' || used.length !== STEPS || used.some((st) => st.providerId !== 'ollama' || st.output.length < TEXT.length * 0.99)) {
      throw new Error(`the run did not stream from the fake model (status ${finished.status}, providers ${used.map((st) => st.providerId)}, output sizes ${used.map((st) => st.output.length)})`)
    }
    const mainAfter = await app.evaluate(() => process.cpuUsage())
    let profile = null
    if (PROFILE) profile = (await cdp.send('Profiler.stop')).profile
    const after = Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]))
    const cpu = (name) => (after[name] - before[name]) * 1000
    const m = await page.evaluate(() => ({ long: window.__bench.long, frames: window.__bench.frames, heap: performance.memory?.usedJSHeapSize ?? 0 }))
    return {
      seconds,
      longTasks: m.long.length,
      longMs: m.long.reduce((a, b) => a + b, 0),
      worstMs: Math.max(0, ...m.long),
      fps: m.frames / seconds,
      mainMs: (mainAfter.user - mainBefore.user + mainAfter.system - mainBefore.system) / 1000,
      profile,
      taskMs: cpu('TaskDuration'),
      scriptMs: cpu('ScriptDuration'),
      layoutMs: cpu('LayoutDuration') + cpu('RecalcStyleDuration'),
      heapMB: m.heap / 1048576
    }
  } finally {
    await app.close()
    await rm(userData, { recursive: true, force: true })
  }
}

/** Self time per function from a V8 CPU profile, biggest first. */
function topFunctions(profile, limit = 14) {
  const byId = new Map(profile.nodes.map((n) => [n.id, n]))
  const self = new Map()
  profile.samples.forEach((id, i) => {
    const frame = byId.get(id).callFrame
    const key = `${frame.functionName || '(anonymous)'}  ${frame.url.split('/').pop() || '(native)'}:${frame.lineNumber + 1}`
    self.set(key, (self.get(key) ?? 0) + (profile.timeDeltas[i] ?? 0))
  })
  const total = [...self.values()].reduce((a, b) => a + b, 0)
  return [...self.entries()].sort((a, b) => b[1] - a[1]).slice(0, limit).map(([k, v]) => `    ${(v / 1000).toFixed(0).padStart(6)} ms  ${((100 * v) / total).toFixed(1).padStart(5)}%  ${k}`)
}

try {
  console.log(`fake model streams ${KB} KB x ${STEPS} steps per run, ${RUNS} runs\n`)
  const results = []
  for (let i = 0; i < RUNS; i++) results.push(await once())
  const row = (label, pick, unit) => console.log(`  ${label.padEnd(26)} median ${median(results.map((r) => pick(r))).toFixed(1)} ${unit}`)
  row('run took', (r) => r.seconds, 's')
  row('long tasks (>50 ms)', (r) => r.longTasks, '')
  row('time in long tasks', (r) => r.longMs, 'ms')
  row('worst single task', (r) => r.worstMs, 'ms')
  row('frames per second', (r) => r.fps, 'fps')
  row('main process CPU', (r) => r.mainMs, 'ms')
  row('renderer CPU (all tasks)', (r) => r.taskMs, 'ms')
  row('  of which script', (r) => r.scriptMs, 'ms')
  row('  of which layout + style', (r) => r.layoutMs, 'ms')
  if (PROFILE && results[0]?.profile) {
    console.log('\n  where the renderer spends its script time (self time, first run):')
    for (const line of topFunctions(results[0].profile)) console.log(line)
  }
  row('renderer JS heap at end', (r) => r.heapMB, 'MB')
} finally {
  model.close()
}
