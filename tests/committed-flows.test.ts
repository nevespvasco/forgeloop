import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { FactoryExportSchema, type Step } from '@shared/domain'
import { listProjectFlows, stableFlowJson } from '@core/project-flows'

/** The workflows this repository keeps in `.factory/flows` load in the app and are in the form a save would write. */
const root = resolve(__dirname, '..')
const dir = join(root, '.factory', 'flows')
const files = readdirSync(dir).filter((n) => n.endsWith('.flow.json'))

const walk = (steps: readonly Step[]): Step[] => steps.flatMap((s) => [s, ...walk(s.steps ?? [])])

describe('committed workflows', () => {
  it('all load as workflows', async () => {
    const flows = await listProjectFlows(root)
    expect(flows.length).toBe(files.length)
    for (const flow of flows) expect(flow.error, flow.file).toBeUndefined()
  })

  it.each(files)('%s is stable, and its loops stop on a marker that no prompt contains', (name) => {
    const text = readFileSync(join(dir, name), 'utf8')
    const parsed = FactoryExportSchema.parse(JSON.parse(text))
    expect(stableFlowJson(parsed.factory)).toBe(text)
    const steps = walk(parsed.factory.steps)
    for (const loop of steps.filter((s) => s.kind === 'loop' && s.stopWhen)) {
      // `stopWhen` matches any output of a pass: a model that echoes the marker would end the loop early.
      for (const s of steps) expect(s.prompt.toLowerCase()).not.toContain(loop.stopWhen?.toLowerCase())
      // Commands are literal text and imports never trust them: the run still asks before each one.
      expect(parsed.factory.trustCommands).toBeUndefined()
    }
  })
})
