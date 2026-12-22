import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { describe, expect, it } from 'vitest'
import { executeRun } from '../src/core/engine/engine'
import { UNJUDGED_ERROR_PREFIX, VERIFICATION_ERROR_PREFIX } from '../src/shared/autopilot-helpers'
import type { Step } from '../src/shared/domain'
import { matchTrajectory, trajectoryOf, type Trajectory } from '../src/shared/trajectory'
import { factory, host, run, scripted, step } from '../tests/engine-helpers'
import { CASES, type Answer, type EvalCase } from './cases'

const block = (category: string, verdict: string, findings: string[] = []) => `\`\`\`verification\n${JSON.stringify({ category, verdict, findings })}\n\`\`\``

function answerFor(kind: Answer, category: string): string | Error {
  switch (kind) {
    case 'pass': return block(category, 'pass')
    case 'fail': return block(category, 'fail', ['something to fix'])
    case 'none': return 'I read the diff and it looks reasonable to me.'
    case 'wrong-category': return block(category === 'baseline' ? 'security' : 'baseline', 'pass')
    case 'bad-json': return '```verification\n{category: baseline, verdict: pass\n```'
    case 'pass-in-prose': return 'Verdict: pass. Everything checks out.'
    case 'error': return new Error('provider unavailable')
  }
}

/** Runs one case on the real engine with scripted reviewers, and returns what the run did. */
async function play(c: EvalCase): Promise<Trajectory> {
  const reviews: Record<string, number> = {}
  const provider = scripted((req) => {
    if (req.prompt.includes('apply the fix')) return 'fixed'
    const category = c.suites.find((s) => req.prompt.includes(`review ${s}`)) ?? 'baseline'
    const list = c.answers[category] ?? ['pass']
    const n = (reviews[category] = (reviews[category] ?? 0) + 1)
    return answerFor(list[Math.min(n, list.length) - 1] ?? 'pass', category)
  })
  const suites: Step[] = c.suites.map((s) => ({ ...step({ id: s === 'baseline' ? 'base' : s, prompt: `review ${s}` }), verifies: s as Step['verifies'] }))
  const loop: Step = { ...step({ id: 'verify', prompt: '' }), kind: 'loop', maxIterations: c.maxRounds ?? 3, stopWhenVerified: true, steps: [step({ id: 'fix', prompt: 'apply the fix' }), ...suites] }
  // The fix step comes first in every round but the first, where there is nothing to fix.
  const { h, events } = host(provider, c.stamps ? { changeStamps: async () => c.stamps?.[Math.min(reviews.baseline ?? 1, c.stamps.length) - 1] ?? {} } : {})
  const finished = await executeRun({ run: run(factory([loop]), c.task ?? 'task'), host: h, signal: new AbortController().signal })
  return trajectoryOf({
    status: finished.status,
    ...(finished.error ? { error: finished.error } : {}),
    prefixes: { unjudged: UNJUDGED_ERROR_PREFIX, verification: VERIFICATION_ERROR_PREFIX, stalledMarker: 'failed in each of the last' },
    stepPaths: finished.stepRuns.filter((s) => s.kind !== 'loop').map((s) => s.path),
    rounds: events.flatMap((e) => (e.type === 'verification.round' ? [e.results] : []))
  })
}

const all: Record<string, Trajectory> = {}

describe('the verification loop on recorded reviewer behaviours (ADR-0127)', () => {
  for (const c of CASES) {
    it(`${c.id}: ${c.about}`, async () => {
      const t = await play(c)
      all[c.id] = t
      expect(matchTrajectory(t, c.expect), JSON.stringify(t)).toEqual([])
    })
  }
  it('writes what every case did, when asked to, so two builds can be compared', () => {
    const out = process.env.EVAL_OUT
    if (!out) return
    mkdirSync(dirname(out), { recursive: true })
    writeFileSync(out, `${JSON.stringify(all, null, 2)}\n`)
  })
})
