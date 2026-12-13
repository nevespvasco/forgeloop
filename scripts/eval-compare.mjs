// Compares two result files written by `npm run eval` (EVAL_OUT=...): the older build against the newer one, case by case.
// Usage: node scripts/eval-compare.mjs older.json newer.json
import { readFileSync } from 'node:fs'

const [older, newer] = process.argv.slice(2)
if (!older || !newer) {
  console.error('Usage: node scripts/eval-compare.mjs older.json newer.json')
  process.exit(2)
}
const a = JSON.parse(readFileSync(older, 'utf8'))
const b = JSON.parse(readFileSync(newer, 'utf8'))
let changed = 0
for (const id of [...new Set([...Object.keys(a), ...Object.keys(b)])].sort((x, y) => (x < y ? -1 : x > y ? 1 : 0))) {
  const x = a[id]
  const y = b[id]
  const lines = []
  if (!x || !y) lines.push(x ? 'missing in the newer run' : 'new case')
  else {
    if (x.end !== y.end) lines.push(`end: ${x.end} -> ${y.end}`)
    if (x.rounds !== y.rounds) lines.push(`rounds: ${x.rounds} -> ${y.rounds}`)
    for (const k of new Set([...Object.keys(x.calls), ...Object.keys(y.calls)])) if ((x.calls[k] ?? 0) !== (y.calls[k] ?? 0)) lines.push(`calls to ${k}: ${x.calls[k] ?? 0} -> ${y.calls[k] ?? 0}`)
    if (JSON.stringify(x.failing) !== JSON.stringify(y.failing)) lines.push(`failing: ${JSON.stringify(x.failing)} -> ${JSON.stringify(y.failing)}`)
  }
  if (lines.length) {
    changed++
    console.log(`${id}\n  ${lines.join('\n  ')}`)
  }
}
console.log(changed === 0 ? 'No case behaves differently.' : `${changed} case${changed === 1 ? '' : 's'} behave differently.`)
