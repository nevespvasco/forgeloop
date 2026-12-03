import { spawn } from 'node:child_process'
import { readFile, stat, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { PassThrough } from 'node:stream'
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'
import { createMcpHandler, runMcpStdio, socketAsk, type AskFn } from '../src/core/providers/approval-bridge/mcp'
import { startApprovalBridge, type BridgeHandler } from '../src/core/providers/approval-bridge/server'
import { tempDir } from './helpers'

const call = (id: number, tool_name: string, input: unknown) => ({
  jsonrpc: '2.0',
  id,
  method: 'tools/call',
  params: { name: 'approve', arguments: { tool_name, input } }
})
const verdict = (response: unknown): { behavior: string; updatedInput?: unknown; message?: string } =>
  JSON.parse((response as { result: { content: { text: string }[] } }).result.content[0]!.text)

describe('the MCP handler', () => {
  const allow: AskFn = async () => ({ allow: true })

  it('answers initialize with the protocol version the client asked for', async () => {
    const handle = createMcpHandler(allow)
    expect(await handle({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } })).toMatchObject({
      id: 1,
      result: { protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'forgeloop-approval' } }
    })
  })

  it('offers one tool, approve, and answers ping', async () => {
    const handle = createMcpHandler(allow)
    const listed = (await handle({ jsonrpc: '2.0', id: 2, method: 'tools/list' })) as { result: { tools: { name: string }[] } }
    expect(listed.result.tools.map((t) => t.name)).toEqual(['approve'])
    expect(await handle({ jsonrpc: '2.0', id: 3, method: 'ping' })).toEqual({ jsonrpc: '2.0', id: 3, result: {} })
  })

  it('hands the question to the app and returns an allow verdict that keeps the input', async () => {
    const asked: unknown[] = []
    const handle = createMcpHandler(async (tool, input) => {
      asked.push([tool, input])
      return { allow: true }
    })
    const response = await handle(call(4, 'Bash', { command: 'pnpm test' }))
    expect(asked).toEqual([['Bash', { command: 'pnpm test' }]])
    expect(verdict(response)).toEqual({ behavior: 'allow', updatedInput: { command: 'pnpm test' } })
  })

  it('returns a deny verdict with the reason', async () => {
    const handle = createMcpHandler(async () => ({ allow: false, message: 'not now' }))
    expect(verdict(await handle(call(5, 'Bash', { command: 'git push' })))).toEqual({ behavior: 'deny', message: 'not now' })
  })

  it('fails closed when asking the app throws', async () => {
    const handle = createMcpHandler(async () => {
      throw new Error('socket gone')
    })
    const answer = verdict(await handle(call(6, 'Bash', { command: 'ls' })))
    expect(answer.behavior).toBe('deny')
    expect(answer.message).toContain('refused')
  })

  it('rejects other tools and unknown requests, and ignores notifications', async () => {
    const handle = createMcpHandler(allow)
    expect(await handle({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'other', arguments: {} } })).toMatchObject({ error: { code: -32602 } })
    expect(await handle({ jsonrpc: '2.0', id: 8, method: 'resources/list' })).toMatchObject({ error: { code: -32601 } })
    expect(await handle({ jsonrpc: '2.0', method: 'notifications/initialized' })).toBeUndefined()
    expect(await handle('garbage')).toBeUndefined()
  })
})

describe('the stdio loop', () => {
  /** Collects what was written to `stream` since the last call, as parsed JSON lines. */
  const collected = new WeakMap<PassThrough, string[]>()
  const track = (stream: PassThrough): PassThrough => {
    const chunks: string[] = []
    collected.set(stream, chunks)
    stream.on('data', (chunk: Buffer) => chunks.push(chunk.toString()))
    return stream
  }
  const lines = (stream: PassThrough): unknown[] =>
    (collected.get(stream)?.splice(0).join('') ?? '')
      .split('\n')
      .filter(Boolean)
      .map((l: string) => JSON.parse(l))

  it('answers each line, ignores blanks, and reports a parse error without stopping', async () => {
    const input = new PassThrough()
    const output = track(new PassThrough())
    const done = runMcpStdio(input, output, async () => ({ allow: true }))
    input.write('\n{not json}\n')
    input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' })}\n`)
    input.end()
    await done
    const out = lines(output) as { id: unknown; error?: { code: number } }[]
    expect(out).toHaveLength(2)
    expect(out[0]).toMatchObject({ id: null, error: { code: -32700 } })
    expect(out[1]).toMatchObject({ id: 1 })
  })

  it('does not hold up a quick answer behind a slow one', async () => {
    const input = new PassThrough()
    const output = track(new PassThrough())
    let release!: () => void
    const slow = new Promise<void>((r) => (release = r))
    const done = runMcpStdio(input, output, async (_tool, ask) => {
      if ((ask as { n: number }).n === 1) await slow
      return { allow: true }
    })
    input.write(`${JSON.stringify(call(1, 'Bash', { n: 1 }))}\n${JSON.stringify(call(2, 'Bash', { n: 2 }))}\n`)
    await new Promise((r) => setTimeout(r, 50))
    expect((lines(output) as { id: number }[]).map((r) => r.id)).toEqual([2])
    release()
    input.end()
    await done
    expect((lines(output) as { id: number }[]).map((r) => r.id)).toEqual([1])
  })
})

describe('the socket bridge', () => {
  const launcher = { execPath: process.execPath, script: '/not/used.mjs' }
  const envOf = async (file: string) => {
    const config = JSON.parse(await readFile(file, 'utf8')) as { mcpServers: Record<string, { command: string; args: string[]; env: Record<string, string> }> }
    return config.mcpServers.forgeloop_approval!
  }

  it('keeps its socket, token and config in a private folder, and removes them on close', async () => {
    const bridge = await startApprovalBridge(launcher, async () => ({ allow: true }))
    const dir = dirname(bridge.mcpConfigFile)
    expect((await stat(dir)).mode & 0o777).toBe(0o700)
    expect((await stat(bridge.mcpConfigFile)).mode & 0o777).toBe(0o600)
    const server = await envOf(bridge.mcpConfigFile)
    expect(server.command).toBe(process.execPath)
    expect(server.args).toEqual(['/not/used.mjs'])
    expect(server.env.ELECTRON_RUN_AS_NODE).toBe('1')
    expect(server.env.FORGELOOP_BRIDGE_TOKEN).toMatch(/^[0-9a-f]{48}$/)
    expect(server.env.FORGELOOP_BRIDGE_SOCKET?.startsWith(dir)).toBe(true)
    await bridge.close()
    await expect(stat(dir)).rejects.toThrow()
  })

  it('carries the question to the handler and the answer back', async () => {
    const asked: [string, unknown][] = []
    const bridge = await startApprovalBridge(launcher, async (tool, input) => {
      asked.push([tool, input])
      return (input as { command: string }).command === 'ls' ? { allow: true } : { allow: false, reason: 'no thanks' }
    })
    try {
      const { env } = await envOf(bridge.mcpConfigFile)
      const ask = socketAsk(env.FORGELOOP_BRIDGE_SOCKET!, env.FORGELOOP_BRIDGE_TOKEN!)
      expect(await ask('Bash', { command: 'ls' })).toEqual({ allow: true })
      expect(await ask('Bash', { command: 'rm -rf x' })).toEqual({ allow: false, message: 'no thanks' })
      expect(asked).toEqual([['Bash', { command: 'ls' }], ['Bash', { command: 'rm -rf x' }]])
    } finally {
      await bridge.close()
    }
  })

  it('ignores a question that does not carry the token', async () => {
    let called = false
    const bridge = await startApprovalBridge(launcher, async () => {
      called = true
      return { allow: true }
    })
    try {
      const { env } = await envOf(bridge.mcpConfigFile)
      const answer = await socketAsk(env.FORGELOOP_BRIDGE_SOCKET!, 'wrong-token')('Bash', { command: 'ls' })
      expect(answer.allow).toBe(false)
      expect(called).toBe(false)
    } finally {
      await bridge.close()
    }
  })

  it('answers one question at a time, in the order they arrived', async () => {
    const log: string[] = []
    const handler: BridgeHandler = async (_tool, input) => {
      const name = (input as { n: string }).n
      log.push(`start ${name}`)
      await new Promise((r) => setTimeout(r, 40))
      log.push(`end ${name}`)
      return { allow: true }
    }
    const bridge = await startApprovalBridge(launcher, handler)
    try {
      const { env } = await envOf(bridge.mcpConfigFile)
      const ask = socketAsk(env.FORGELOOP_BRIDGE_SOCKET!, env.FORGELOOP_BRIDGE_TOKEN!)
      const first = ask('Bash', { n: 'a' })
      await new Promise((r) => setTimeout(r, 10))
      await Promise.all([first, ask('Bash', { n: 'b' })])
      expect(log).toEqual(['start a', 'end a', 'start b', 'end b'])
    } finally {
      await bridge.close()
    }
  })

  it('denies when the handler fails, and a cancelled question does not block the next', async () => {
    let n = 0
    const bridge = await startApprovalBridge(launcher, async () => {
      if (++n === 1) throw new Error('cancelled')
      return { allow: true }
    })
    try {
      const { env } = await envOf(bridge.mcpConfigFile)
      const ask = socketAsk(env.FORGELOOP_BRIDGE_SOCKET!, env.FORGELOOP_BRIDGE_TOKEN!)
      expect((await ask('Bash', { command: 'a' })).allow).toBe(false)
      expect(await ask('Bash', { command: 'b' })).toEqual({ allow: true })
    } finally {
      await bridge.close()
    }
  })

  it('works end to end through the real script, started the way the CLI starts it', async () => {
    const dir = await tempDir('aif-bridge-')
    const entry = resolve('src/core/providers/approval-bridge/mcp.ts')
    const script = join(dir, 'bridge.mjs')
    await writeFile(script, `import { runBridgeFromEnv } from ${JSON.stringify(pathToFileURL(entry).href)}\nawait runBridgeFromEnv()\n`)

    const asked: unknown[] = []
    const bridge = await startApprovalBridge({ execPath: process.execPath, script }, async (tool, input) => {
      asked.push({ tool, input })
      return (input as { command: string }).command.startsWith('git push') ? { allow: false, reason: 'ask me first' } : { allow: true }
    })
    try {
      const server = await envOf(bridge.mcpConfigFile)
      const child = spawn(server.command, server.args, { env: { ...process.env, ...server.env }, stdio: ['pipe', 'pipe', 'inherit'] })
      const responses = new Map<number, unknown>()
      let buffer = ''
      const got = new Promise<void>((resolveDone) => {
        child.stdout.setEncoding('utf8')
        child.stdout.on('data', (chunk: string) => {
          buffer += chunk
          let end: number
          while ((end = buffer.indexOf('\n')) !== -1) {
            const message = JSON.parse(buffer.slice(0, end)) as { id: number }
            buffer = buffer.slice(end + 1)
            responses.set(message.id, message)
            if (responses.size === 3) resolveDone()
          }
        })
      })
      for (const message of [
        { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } },
        call(2, 'Bash', { command: 'pnpm test' }),
        call(3, 'Bash', { command: 'git push origin main' })
      ])
        child.stdin.write(`${JSON.stringify(message)}\n`)
      await Promise.race([got, new Promise((_, reject) => setTimeout(() => reject(new Error('the script did not answer')), 15_000))])
      child.stdin.end()

      expect(verdict(responses.get(2))).toEqual({ behavior: 'allow', updatedInput: { command: 'pnpm test' } })
      expect(verdict(responses.get(3))).toEqual({ behavior: 'deny', message: 'ask me first' })
      expect(asked).toEqual([
        { tool: 'Bash', input: { command: 'pnpm test' } },
        { tool: 'Bash', input: { command: 'git push origin main' } }
      ])
      child.kill()
    } finally {
      await bridge.close()
    }
  }, 30_000)
})
