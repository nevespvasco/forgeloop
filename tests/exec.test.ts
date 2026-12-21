import { existsSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { COMMAND_OUTPUT_LIMIT, commandEnv, runCommand } from '../src/core/exec'
import { tempDir } from './helpers'

const live = (signal = new AbortController().signal) => ({ signal, timeoutMs: 10_000 })

describe.skipIf(process.platform === 'win32')('runCommand', () => {
  it('runs in the given folder and merges stdout and stderr in order', async () => {
    const cwd = await tempDir()
    const seen: string[] = []
    const result = await runCommand('pwd; echo out; echo err >&2; exit 3', { cwd, ...live(), onData: (t) => seen.push(t) })
    expect(result.exitCode).toBe(3)
    expect(result.timedOut).toBe(false)
    expect(result.output).toContain('out')
    expect(result.output).toContain('err')
    expect(await readRealPath(cwd)).toBe(result.output.split('\n')[0])
    expect(seen.join('')).toBe(result.output)
  })

  it('treats the command as one shell string (pipes, quotes) and gives it no stdin', async () => {
    const cwd = await tempDir()
    const result = await runCommand(`printf 'a b\\nc d\\n' | tr a-z A-Z; cat; echo done`, { cwd, ...live() })
    expect(result.output).toBe('A B\nC D\ndone\n') // `cat` saw EOF instead of hanging
  })

  it('passes only a whitelist of environment variables, with an augmented PATH', async () => {
    const cwd = await tempDir()
    process.env.AIF_TEST_SECRET = 'hunter2'
    process.env.ANTHROPIC_API_KEY = 'sk-ant-should-not-leak'
    try {
      const result = await runCommand('env', { cwd, ...live() })
      expect(result.output).not.toContain('hunter2')
      expect(result.output).not.toContain('sk-ant-should-not-leak')
      expect(result.output).toMatch(/^PATH=.*\/usr\/bin/m)
      expect(result.output).toMatch(/^HOME=/m)
    } finally {
      delete process.env.AIF_TEST_SECRET
      delete process.env.ANTHROPIC_API_KEY
    }
    const env = commandEnv({ PATH: '/x', HOME: '/h', TOKEN: 't', LC_ALL: 'C', GITHUB_TOKEN: 'g' })
    expect(Object.keys(env).sort()).toEqual(['CI', 'HOME', 'LC_ALL', 'NO_COLOR', 'PATH', 'TERM'])
  })

  it('kills the whole process group on timeout, including background children', async () => {
    const cwd = await tempDir()
    const pidFile = join(cwd, 'pid')
    const started = Date.now()
    const result = await runCommand(`sleep 60 & echo $! > pid; wait`, { cwd, signal: new AbortController().signal, timeoutMs: 300 })
    expect(result.timedOut).toBe(true)
    expect(result.exitCode).toBeNull()
    expect(Date.now() - started).toBeLessThan(8000)
    const pid = Number((await readFile(pidFile, 'utf8')).trim())
    await new Promise((r) => setTimeout(r, 100))
    expect(isAlive(pid)).toBe(false)
  })

  // A test runner starts its servers in a group of their own (ADR-0169): a signal to the command's group never reaches them.
  const DETACHED = `"${process.execPath}" -e "const c=require('child_process').spawn(process.execPath,['-e','setInterval(()=>{},1e3)'],{detached:true,stdio:'ignore'});require('fs').writeFileSync('pid',String(c.pid));c.unref();SETTLE"`

  it('stops what the command started in a group of its own when it times out', async () => {
    const cwd = await tempDir()
    const result = await runCommand(DETACHED.replace('SETTLE', 'setInterval(()=>{},1e3)'), { cwd, signal: new AbortController().signal, timeoutMs: 600 })
    expect(result.timedOut).toBe(true)
    const pid = Number((await readFile(join(cwd, 'pid'), 'utf8')).trim())
    expect(pid).toBeGreaterThan(1)
    expect(isAlive(pid)).toBe(false) // already gone when the command returns: the next command finds its address free
  })

  it('stops it when aborted, even after its parent is gone', async () => {
    const cwd = await tempDir()
    const controller = new AbortController()
    // The parent leaves at once and the shell waits: by the abort the server is an orphan, and only its mark finds it.
    const running = runCommand(`${DETACHED.replace('SETTLE', '')}; sleep 60`, { cwd, signal: controller.signal, timeoutMs: 10_000 })
    await waitFor(() => existsSync(join(cwd, 'pid')))
    const pid = Number((await readFile(join(cwd, 'pid'), 'utf8')).trim())
    await new Promise((r) => setTimeout(r, 200))
    expect(isAlive(pid)).toBe(true)
    controller.abort()
    await running
    expect(isAlive(pid)).toBe(false)
  })

  it('leaves it alone when the command ends by itself, unless asked to reap', async () => {
    const kept = await tempDir()
    expect((await runCommand(DETACHED.replace('SETTLE', ''), { cwd: kept, ...live() })).exitCode).toBe(0)
    const keptPid = Number((await readFile(join(kept, 'pid'), 'utf8')).trim())
    expect(isAlive(keptPid)).toBe(true) // a person's own factory may start a server for its later steps
    process.kill(keptPid, 'SIGKILL')

    const reaped = await tempDir()
    expect((await runCommand(DETACHED.replace('SETTLE', ''), { cwd: reaped, ...live(), reap: true })).exitCode).toBe(0)
    expect(isAlive(Number((await readFile(join(reaped, 'pid'), 'utf8')).trim()))).toBe(false)
  })

  it('gives every command a mark of its own', async () => {
    const cwd = await tempDir()
    const one = (await runCommand('echo $FORGELOOP_COMMAND_ID', { cwd, ...live() })).output.trim()
    const two = (await runCommand('echo $FORGELOOP_COMMAND_ID', { cwd, ...live() })).output.trim()
    expect(one).toMatch(/^[0-9a-f]{24}$/)
    expect(two).not.toBe(one)
  })

  it('kills the process group when aborted', async () => {
    const cwd = await tempDir()
    const controller = new AbortController()
    const promise = runCommand('echo started; sleep 60', { cwd, signal: controller.signal, timeoutMs: 60_000 })
    await new Promise((r) => setTimeout(r, 150))
    controller.abort()
    const result = await promise
    expect(result.output).toContain('started')
    expect(result.exitCode).toBeNull()
    expect(result.timedOut).toBe(false)
  })

  it('refuses to start when already aborted', async () => {
    const controller = new AbortController()
    controller.abort()
    await expect(runCommand('echo hi', { cwd: await tempDir(), signal: controller.signal, timeoutMs: 1000 })).rejects.toThrow(/Cancelled/)
  })

  it('keeps only the tail of very long output and says so', async () => {
    const cwd = await tempDir()
    const result = await runCommand(`i=0; while [ $i -lt 40000 ]; do echo "line $i padding padding padding"; i=$((i+1)); done; echo THE-END`, { cwd, ...live() })
    expect(result.exitCode).toBe(0)
    expect(result.output.length).toBeLessThanOrEqual(COMMAND_OUTPUT_LIMIT + 200)
    expect(result.output.startsWith('[… earlier output dropped')).toBe(true)
    expect(result.output.trimEnd().endsWith('THE-END')).toBe(true)
  })

  it('stops streaming deltas after ~200 KB but still returns the tail', async () => {
    const cwd = await tempDir()
    let streamed = 0
    await runCommand(`head -c 600000 /dev/zero | tr '\\0' 'x'`, { cwd, ...live(), onData: (t) => (streamed += t.length) })
    expect(streamed).toBeLessThan(COMMAND_OUTPUT_LIMIT + 70_000)
  })

  it('fails clearly when the folder is missing or not a directory', async () => {
    const cwd = await tempDir()
    await expect(runCommand('echo', { cwd: join(cwd, 'nope'), ...live() })).rejects.toThrow(/not found or not a directory/)
    await writeFile(join(cwd, 'file'), 'x')
    await expect(runCommand('echo', { cwd: join(cwd, 'file'), ...live() })).rejects.toThrow(/not found or not a directory/)
    await expect(runCommand('echo', { cwd: '', ...live() })).rejects.toThrow(/project folder/)
  })

  it('rejects empty commands and NUL bytes', async () => {
    const cwd = await tempDir()
    await expect(runCommand('   ', { cwd, ...live() })).rejects.toThrow(/empty/)
    await expect(runCommand('echo a\0b', { cwd, ...live() })).rejects.toThrow(/NUL/)
  })

  it('does not honour its own marker when the command is hostile text (no templating, no extra shell layer)', async () => {
    const cwd = await tempDir()
    const marker = join(cwd, 'pwned')
    // The text is data to `sh -c`; nothing here is interpolated by us.
    const result = await runCommand(`echo '{{previous}}'; echo "\${HOME:+set}"`, { cwd, ...live() })
    expect(result.output).toBe('{{previous}}\nset\n')
    expect(existsSync(marker)).toBe(false)
  })
})

async function readRealPath(p: string): Promise<string> {
  const { realpath } = await import('node:fs/promises')
  return realpath(p)
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

async function waitFor(check: () => boolean, ms = 5000): Promise<void> {
  const until = Date.now() + ms
  while (!check() && Date.now() < until) await new Promise((r) => setTimeout(r, 25))
}
