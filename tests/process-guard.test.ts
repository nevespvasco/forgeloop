import { spawn } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import { ProcessGuard } from '../src/core/providers/process'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

function start(limitMs: number) {
  const child = spawn('sleep', ['30'], { detached: true, stdio: 'ignore' })
  return { child, guard: new ProcessGuard(child, limitMs) }
}

describe('ProcessGuard.touch', () => {
  it('restarts the whole limit while the clock runs', async () => {
    const { guard } = start(400)
    guard.arm()
    for (let i = 0; i < 4; i++) {
      await sleep(200)
      guard.touch()
    }
    expect(guard.timedOut).toBe(false)
    await sleep(600)
    expect(guard.timedOut).toBe(true)
    await guard.exit
  })

  it('does not start a stopped clock (waiting on a person)', async () => {
    const { guard } = start(200)
    guard.arm()
    guard.disarm()
    guard.touch()
    await sleep(500)
    expect(guard.timedOut).toBe(false)
    guard.stop()
    guard.killTree()
    await guard.exit
  })
})
