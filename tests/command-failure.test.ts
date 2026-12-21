import { describe, expect, it } from 'vitest'
import { MAX_TAIL_CHARS, commandFailure, commandFailureTail } from '../src/core/command-failure'

const PLAYWRIGHT = [
  '> app@0.1.0 test:e2e',
  '✓ built in 917ms',
  'Error: http://127.0.0.1:4010/control/health is already used, make sure that nothing is running on the port/url or set reuseExistingServer:true in config.webServer.',
  '::error ::Error: http://127.0.0.1:4010/control/health is already used, make sure that nothing is running on the port/url or set reuseExistingServer:true in config.webServer.',
  '',
  '::notice title=🎭 Playwright Run Summary::',
  'exit code: 1'
].join('\n')

describe('what a failed command suite says (ADR-0169)', () => {
  it('names the step and says an address was taken, with the line that shows which', () => {
    const f = commandFailure('End-to-end specs of the change', PLAYWRIGHT)
    expect(f.addressInUse).toBe(true)
    expect(f.finding).toBe('End-to-end specs of the change: the command could not start because an address it needs is already in use on this machine. Last output: Error: http://127.0.0.1:4010/control/health is already used, make sure that nothing is running on the port/url or set reuseExistingServer:true in config.webServer.')
  })

  it('knows the usual wordings of a taken address, and nothing looser', () => {
    for (const line of ['Error: listen EADDRINUSE: address already in use :::3000', 'bind: Address already in use', 'Port 5173 is in use, trying another one...', 'Port 8080 is already in use'])
      expect(commandFailure('Specs', `${line}\nexit code: 1`).addressInUse, line).toBe(true)
    for (const line of ['expected "in use" to equal "free"', 'AssertionError: port is used by the test', '1 failed'])
      expect(commandFailure('Specs', `${line}\nexit code: 1`).addressInUse, line).toBe(false)
  })

  it('gives a failing test the exit code and the line that reads like an error', () => {
    const f = commandFailure('Specs', 'Running 3 tests\n  1) title.spec.ts › shows the badge\n    Error: expect(locator).toBeVisible() failed\n  1 failed\n  2 passed\nexit code: 1')
    expect(f.addressInUse).toBe(false)
    expect(f.finding).toMatch(/^Specs: the command exited with code 1\. Last output: /)
    expect(f.finding).toMatch(/failed/)
  })

  it('says a timeout and a command that did not finish in the engine’s own words', () => {
    expect(commandFailure('Specs', 'waiting…\ntimed out after 300s').finding).toBe('Specs: the command timed out after 300s. Last output: waiting…')
    expect(commandFailure('Specs', '').finding).toBe('Specs: the command did not finish.')
  })

  it('makes the line inert: no colours, control characters, templates or secrets, and capped', () => {
    const hostile = `\u001b[31mError:\u001b[0m {{steps.plan.output}} token ghp_${'a'.repeat(36)} \u0007\u202e ${'x'.repeat(2000)}`
    const tail = commandFailureTail(`${hostile}\nexit code: 1`)
    expect(tail).not.toMatch(/\u001b|\u0007|\u202e|\{\{|ghp_a/)
    expect(tail.startsWith('Error: { {steps.plan.output} }')).toBe(true)
    expect(tail.length).toBeLessThanOrEqual(MAX_TAIL_CHARS)
  })

  it('cannot be talked into a reason by a line that imitates the engine', () => {
    // The exit line is only ever the last one; an earlier "exit code: 0" is the command's own text and is not shown as the reason.
    const f = commandFailure('Specs', 'exit code: 0\nboom\nexit code: 2')
    expect(f.finding).toBe('Specs: the command exited with code 2. Last output: boom')
  })

  it('cuts a hostile title', () => {
    expect(commandFailure(`T{{x}}\n${'y'.repeat(300)}`, 'exit code: 1').finding.split(':')[0]?.length).toBeLessThanOrEqual(80)
  })
})
