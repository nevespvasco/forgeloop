// Where a run's tokens went, step by step, in weighted units (see src/shared/run-cost.ts).
// Usage: node scripts/run-cost.mjs <run id | path to a run folder> [more runs...]
// Run ids are looked up in the Autopilot data folder, then the assisted app's; set FORGELOOP_DATA to look somewhere else.
// Needs a Node that strips TypeScript types: src/shared/run-cost.ts imports nothing.
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

// The report is TypeScript that imports nothing, so a Node that strips types can load it; the repo allows Node 22, which may not.
const { summarizeRunCost } = await import('../src/shared/run-cost.ts').catch(() => {
  console.error(`This script needs a Node that runs TypeScript files (22.18 or newer, or 23.6 or newer). This is ${process.version}.`)
  process.exit(1)
})

const args = process.argv.slice(2)
if (args.length === 0) {
  console.error('Usage: node scripts/run-cost.mjs <run id | run folder> [more...]')
  process.exit(2)
}

const home = homedir()
const roots = [
  process.env.FORGELOOP_DATA,
  join(home, 'Library/Application Support/Forgeloop Autopilot/data'),
  join(home, 'Library/Application Support/Forgeloop/data'),
  join(home, '.config/Forgeloop Autopilot/data'),
  join(home, '.config/Forgeloop/data')
].filter(Boolean)

function folderOf(arg) {
  if (existsSync(join(resolve(arg), 'events.jsonl'))) return resolve(arg)
  for (const root of roots) if (existsSync(join(root, 'runs', arg, 'events.jsonl'))) return join(root, 'runs', arg)
  return undefined
}

const fmt = (n) => (Math.round(n / 1e3) >= 1000 ? `${(n / 1e6).toFixed(2)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(Math.round(n)))
const pad = (s, n) => String(s).padEnd(n)
const num = (s, n) => String(s).padStart(n)

for (const arg of args) {
  const folder = folderOf(arg)
  if (!folder) {
    console.error(`No run found for "${arg}".`)
    process.exitCode = 1
    continue
  }
  // The last record of a step wins: a step is written when it starts and again when it finishes.
  const finished = new Map()
  let attemptStartedAt
  for (const line of readFileSync(join(folder, 'events.jsonl'), 'utf8').split('\n')) {
    if (!line.trim()) continue
    let event
    try {
      event = JSON.parse(line)
    } catch {
      continue
    }
    if (event.type === 'run.started') attemptStartedAt = event.run?.startedAt
    if (event.type === 'step.finished' && event.step?.path) finished.set(event.step.path, event.step)
  }
  const summary = summarizeRunCost([...finished.values()], { attemptStartedAt })
  console.log(`\n${folder.split('/').at(-1)}   total ${fmt(summary.totalUnits)} units   cache writes ${(summary.cacheWriteShare * 100).toFixed(0)}% of them   ${summary.inheritedCalls} calls inherited from an earlier attempt (not counted)`)
  console.log(`${pad('step', 22)}${num('calls', 6)}${num('skipped', 9)}${num('input', 9)}${num('output', 9)}${num('c.read', 9)}${num('c.write', 9)}${num('units', 9)}${num('share', 7)}`)
  for (const r of summary.rows)
    console.log(
      `${pad(r.label.slice(0, 21), 22)}${num(r.calls, 6)}${num(r.skipped, 9)}${num(fmt(r.inputTokens), 9)}${num(fmt(r.outputTokens), 9)}${num(fmt(r.cacheReadTokens), 9)}${num(fmt(r.cacheWriteTokens), 9)}${num(fmt(r.units), 9)}${num(`${(r.share * 100).toFixed(0)}%`, 7)}`
    )
}
