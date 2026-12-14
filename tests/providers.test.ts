import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { chmod, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ProviderConfigSchema, type ProviderConfig } from '../src/shared/domain'
import { AnthropicProvider } from '../src/core/providers/anthropic'
import { buildCliArgs, canEditProject, CliProvider, READ_ONLY_REVIEW_RULE, READ_ONLY_RULE } from '../src/core/providers/cli'
import { OpenAICompatibleProvider } from '../src/core/providers/openai'
import { parseSse } from '../src/core/providers/sse'
import type { Chunk, ModelProvider } from '../src/core/providers/types'
import { tempDir } from './helpers'

const servers: Server[] = []
afterEach(() => {
  for (const s of servers.splice(0)) s.close()
})

async function serve(handler: (req: IncomingMessage, res: ServerResponse, body: string) => void): Promise<string> {
  const server = createServer((req, res) => {
    let body = ''
    req.on('data', (c) => (body += c))
    req.on('end', () => handler(req, res, body))
  })
  servers.push(server)
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}

const config = (extra: Partial<ProviderConfig>): ProviderConfig =>
  ProviderConfigSchema.parse({ id: 'p', name: 'P', kind: 'openai-compatible', defaultModel: 'm', ...extra })

async function collect(provider: ModelProvider, prompt = 'hi', extra: { signal?: AbortSignal; system?: string; cwd?: string; allowEdits?: boolean; proposeFiles?: boolean } = {}) {
  let text = ''
  const usage: Chunk[] = []
  for await (const c of provider.generate({ prompt, signal: extra.signal ?? new AbortController().signal, ...extra })) {
    if (c.type === 'text') text += c.text
    else usage.push(c)
  }
  return { text, usage }
}

describe('parseSse', () => {
  it('handles chunk boundaries, CRLF, comments and multi-line data', async () => {
    const enc = new TextEncoder()
    const parts = [': ping\r\nevent: a\r\ndata: 1\r\n\r\nda', 'ta: x\ndata: y\n\nevent: z\ndata: last']
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        parts.forEach((p) => c.enqueue(enc.encode(p)))
        c.close()
      }
    })
    const out = []
    for await (const m of parseSse(body)) out.push(m)
    expect(out).toEqual([{ event: 'a', data: '1' }, { event: undefined, data: 'x\ny' }, { event: 'z', data: 'last' }])
  })
})

describe('AnthropicProvider', () => {
  const sse = (events: object[]) => events.map((e) => `event: x\ndata: ${JSON.stringify(e)}\n\n`).join('')

  it('streams text and usage, and sends key, model and system prompt', async () => {
    let seen: { headers: IncomingMessage['headers']; body: any } | undefined
    const base = await serve((req, res, body) => {
      seen = { headers: req.headers, body: JSON.parse(body) }
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.end(sse([
        { type: 'message_start', message: { usage: { input_tokens: 12 } } },
        { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Hel' } },
        { type: 'content_block_delta', delta: { type: 'text_delta', text: 'lo' } },
        { type: 'message_delta', usage: { output_tokens: 3 } }
      ]))
    })
    const provider = new AnthropicProvider(config({ kind: 'anthropic-api', baseUrl: base, defaultModel: 'claude-x' }), 'sk-test')
    const { text, usage } = await collect(provider, 'question', { system: 'be brief' })
    expect(text).toBe('Hello')
    expect(usage).toEqual([{ type: 'usage', usage: { inputTokens: 12 } }, { type: 'usage', usage: { outputTokens: 3 } }])
    expect(seen?.headers['x-api-key']).toBe('sk-test')
    expect(seen?.body).toMatchObject({ model: 'claude-x', system: 'be brief', stream: true, messages: [{ role: 'user', content: 'question' }] })
  })

  it('adds cache reads and writes to the input and reports them separately', async () => {
    const base = await serve((_q, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.end(sse([
        { type: 'message_start', message: { usage: { input_tokens: 20, cache_creation_input_tokens: 300, cache_read_input_tokens: 4000 } } },
        { type: 'content_block_delta', delta: { type: 'text_delta', text: 'ok' } },
        { type: 'message_delta', usage: { output_tokens: 3 } }
      ]))
    })
    const provider = new AnthropicProvider(config({ kind: 'anthropic-api', baseUrl: base, defaultModel: 'claude-x' }), 'sk-test')
    const { usage } = await collect(provider)
    expect(usage[0]).toEqual({ type: 'usage', usage: { inputTokens: 4320, cacheReadTokens: 4000, cacheWriteTokens: 300 } })
  })

  it('fails a reply that hit the output limit instead of passing it on as finished', async () => {
    const base = await serve((_q, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.end(sse([
        { type: 'message_start', message: { usage: { input_tokens: 5 } } },
        { type: 'content_block_delta', delta: { type: 'text_delta', text: 'half a fi' } },
        { type: 'message_delta', delta: { stop_reason: 'max_tokens' }, usage: { output_tokens: 8192 } }
      ]))
    })
    const provider = new AnthropicProvider(config({ kind: 'anthropic-api', baseUrl: base }), 'k')
    await expect(collect(provider)).rejects.toMatchObject({ code: 'truncated', retryable: false })
  })

  it('uses the step\'s output limit, and names it when the answer is cut off', async () => {
    let seen: any
    const base = await serve((_q, res, body) => {
      seen = JSON.parse(body)
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.end(sse([{ type: 'message_delta', delta: { stop_reason: 'max_tokens' }, usage: { output_tokens: 16384 } }]))
    })
    const provider = new AnthropicProvider(config({ kind: 'anthropic-api', baseUrl: base }), 'k')
    await expect(
      (async () => {
        for await (const _ of provider.generate({ prompt: 'x', maxOutputTokens: 16384, signal: new AbortController().signal })) void _
      })()
    ).rejects.toThrow(/16384 tokens/)
    expect(seen.max_tokens).toBe(16384)
  })

  it('splits the prompt at the cache hint with one breakpoint, and changes nothing without a hint', async () => {
    const bodies: any[] = []
    const base = await serve((_q, res, body) => {
      bodies.push(JSON.parse(body))
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.end(sse([{ type: 'content_block_delta', delta: { type: 'text_delta', text: 'ok' } }, { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 1 } }]))
    })
    const provider = new AnthropicProvider(config({ kind: 'anthropic-api', baseUrl: base }), 'k')
    const call = async (extra: object) => {
      for await (const _ of provider.generate({ prompt: 'STABLE-then-changing', system: 'sys', signal: new AbortController().signal, ...extra })) void _
    }
    await call({})
    await call({ cache: { promptChars: 6 } })
    await call({ cache: { promptChars: 'STABLE-then-changing'.length } })
    await call({ cache: { system: true } })
    expect(bodies[0].system).toBe('sys')
    expect(bodies[0].messages).toEqual([{ role: 'user', content: 'STABLE-then-changing' }])
    expect(bodies[1].system).toBe('sys')
    expect(bodies[1].messages[0].content).toEqual([{ type: 'text', text: 'STABLE', cache_control: { type: 'ephemeral' } }, { type: 'text', text: '-then-changing' }])
    expect(bodies[1].messages[0].content.map((b: { text: string }) => b.text).join('')).toBe('STABLE-then-changing')
    // No empty text block: the API refuses those.
    expect(bodies[2].messages[0].content).toEqual([{ type: 'text', text: 'STABLE-then-changing', cache_control: { type: 'ephemeral' } }])
    expect(bodies[3].system).toEqual([{ type: 'text', text: 'sys', cache_control: { type: 'ephemeral' } }])
    expect(bodies[3].messages).toEqual([{ role: 'user', content: 'STABLE-then-changing' }])
  })

  it('accepts end_turn and tool_use stops as finished', async () => {
    const base = await serve((_q, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.end(sse([{ type: 'content_block_delta', delta: { type: 'text_delta', text: 'ok' } }, { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 1 } }]))
    })
    expect((await collect(new AnthropicProvider(config({ kind: 'anthropic-api', baseUrl: base }), 'k'))).text).toBe('ok')
  })

  it('explains missing keys and auth failures', async () => {
    await expect(collect(new AnthropicProvider(config({ kind: 'anthropic-api' }), undefined))).rejects.toThrow(/no API key/)
    const base = await serve((_q, res) => (res.writeHead(401), res.end(JSON.stringify({ error: { message: 'invalid x-api-key' } }))))
    const provider = new AnthropicProvider(config({ kind: 'anthropic-api', baseUrl: base }), 'bad')
    await expect(collect(provider)).rejects.toThrow(/rejected the credentials.*invalid x-api-key/)
  })

  it('flags rate limits as retryable', async () => {
    const base = await serve((_q, res) => (res.writeHead(429), res.end('{}')))
    const provider = new AnthropicProvider(config({ kind: 'anthropic-api', baseUrl: base }), 'k')
    await expect(collect(provider)).rejects.toMatchObject({ code: 'rate-limit', options: { retryable: true } })
  })

  it('surfaces stream errors', async () => {
    const base = await serve((_q, res) => (res.writeHead(200), res.end(sse([{ type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } }]))))
    const provider = new AnthropicProvider(config({ kind: 'anthropic-api', baseUrl: base }), 'k')
    await expect(collect(provider)).rejects.toMatchObject({ code: 'overloaded' })
  })

  it('aborts in flight', async () => {
    const base = await serve((_q, res) => res.writeHead(200, { 'content-type': 'text/event-stream' }).write(': hold\n\n'))
    const provider = new AnthropicProvider(config({ kind: 'anthropic-api', baseUrl: base }), 'k')
    const controller = new AbortController()
    setTimeout(() => controller.abort(), 50)
    await expect(collect(provider, 'x', { signal: controller.signal })).rejects.toThrow()
  })
})

describe('OpenAICompatibleProvider', () => {
  it('streams deltas without a key for local servers', async () => {
    let auth: string | undefined
    const base = await serve((req, res) => {
      auth = req.headers.authorization
      res.writeHead(200)
      res.end(
        [
          { choices: [{ delta: { content: 'a' } }] },
          { choices: [{ delta: { content: 'b' } }] },
          { choices: [], usage: { prompt_tokens: 4, completion_tokens: 2 } }
        ].map((c) => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n'
      )
    })
    const provider = new OpenAICompatibleProvider(config({ baseUrl: base, requiresKey: false }), undefined)
    const { text, usage } = await collect(provider)
    expect(text).toBe('ab')
    expect(usage).toEqual([{ type: 'usage', usage: { inputTokens: 4, outputTokens: 2 } }])
    expect(auth).toBeUndefined()
  })

  it('reads cached prompt tokens and never trusts a count above the prompt', async () => {
    const reply = (usage: object) => async (_q: IncomingMessage, res: ServerResponse) => {
      res.writeHead(200)
      res.end(`data: ${JSON.stringify({ choices: [], usage })}\n\ndata: [DONE]\n\n`)
    }
    const a = await serve(reply({ prompt_tokens: 2000, completion_tokens: 5, prompt_tokens_details: { cached_tokens: 1500 } }))
    expect((await collect(new OpenAICompatibleProvider(config({ baseUrl: a, requiresKey: false }), undefined))).usage).toEqual([
      { type: 'usage', usage: { inputTokens: 2000, outputTokens: 5, cacheReadTokens: 1500 } }
    ])
    const b = await serve(reply({ prompt_tokens: 10, completion_tokens: 1, prompt_tokens_details: { cached_tokens: 99999 } }))
    expect((await collect(new OpenAICompatibleProvider(config({ baseUrl: b, requiresKey: false }), undefined))).usage).toEqual([
      { type: 'usage', usage: { inputTokens: 10, outputTokens: 1, cacheReadTokens: 10 } }
    ])
  })

  it('fails a reply cut off by finish_reason length', async () => {
    const base = await serve((_q, res) => {
      res.writeHead(200)
      res.end(`data: ${JSON.stringify({ choices: [{ delta: { content: 'half' }, finish_reason: 'length' }] })}\n\ndata: [DONE]\n\n`)
    })
    await expect(collect(new OpenAICompatibleProvider(config({ baseUrl: base, requiresKey: false }), undefined))).rejects.toMatchObject({ code: 'truncated' })
  })

  it('sends the bearer token and requires a key when configured', async () => {
    let auth: string | undefined
    const base = await serve((req, res) => ((auth = req.headers.authorization), res.writeHead(200), res.end('data: [DONE]\n\n')))
    await collect(new OpenAICompatibleProvider(config({ baseUrl: base, requiresKey: true }), 'sk-1'))
    expect(auth).toBe('Bearer sk-1')
    await expect(collect(new OpenAICompatibleProvider(config({ baseUrl: base, requiresKey: true }), undefined))).rejects.toThrow(/no API key/)
  })

  it('reports an unreachable server clearly', async () => {
    const provider = new OpenAICompatibleProvider(config({ baseUrl: 'http://127.0.0.1:1', requiresKey: false }), undefined)
    await expect(collect(provider)).rejects.toMatchObject({ code: 'network' })
  })
})

describe('CliProvider', () => {
  async function script(body: string): Promise<string> {
    const dir = await tempDir()
    const file = join(dir, 'fake-cli.sh')
    await writeFile(file, `#!/bin/sh\n${body}\n`)
    await chmod(file, 0o755)
    return file
  }

  it('builds argv from placeholders, model flag and prompt mode', () => {
    const base = config({ kind: 'cli', command: 'x', args: ['-p'], modelFlag: '--model', promptVia: 'arg' })
    expect(buildCliArgs(base, 'opus', 'PROMPT')).toEqual(['-p', '--model', 'opus', 'PROMPT'])
    expect(buildCliArgs({ ...base, args: ['run', '{model}', '{prompt}'] }, 'm', 'P')).toEqual(['run', 'm', 'P'])
    expect(buildCliArgs({ ...base, promptVia: 'stdin' }, undefined, 'P')).toEqual(['-p'])
  })

  it('adds the edit args only when edits are allowed, before a trailing stdin marker', () => {
    const claude = config({ kind: 'cli', command: 'x', args: ['-p', '--output-format', 'text'], editArgs: ['--permission-mode', 'acceptEdits'], modelFlag: '--model' })
    expect(buildCliArgs(claude, 'opus', 'P')).toEqual(['-p', '--output-format', 'text', '--model', 'opus'])
    expect(buildCliArgs(claude, 'opus', 'P', true)).toEqual(['-p', '--output-format', 'text', '--permission-mode', 'acceptEdits', '--model', 'opus'])
    const codex = config({ kind: 'cli', command: 'x', args: ['exec', '-'], editArgs: ['--sandbox', 'workspace-write'] })
    expect(buildCliArgs(codex, undefined, 'P', true)).toEqual(['exec', '--sandbox', 'workspace-write', '-'])
    expect(buildCliArgs(config({ kind: 'cli', command: 'x', args: ['-p'] }), undefined, 'P', true)).toEqual(['-p'])
  })

  it('keeps the Claude CLI from loading its own skills, once, and leaves other CLIs alone', () => {
    const claude = config({ id: 'claude-cli', kind: 'cli', command: 'claude', args: ['-p', '--output-format', 'text'], modelFlag: '--model' })
    expect(buildCliArgs(claude, 'opus', 'P')).toEqual(['-p', '--output-format', 'stream-json', '--disable-slash-commands', '--strict-mcp-config', '--verbose', '--model', 'opus'])
    expect(buildCliArgs({ ...claude, args: ['-p', '-'] }, undefined, 'P')).toEqual(['-p', '--disable-slash-commands', '--strict-mcp-config', '--output-format', 'stream-json', '--verbose', '-'])
    expect(buildCliArgs({ ...claude, args: ['-p', '--disable-slash-commands'] }, undefined, 'P')).toEqual(['-p', '--disable-slash-commands', '--strict-mcp-config', '--output-format', 'stream-json', '--verbose'])
    // The format is the app's to choose, whatever the saved provider says; a format the user already set to stream-json is kept once.
    expect(buildCliArgs({ ...claude, args: ['-p', '--output-format', 'json', '--verbose'] }, undefined, 'P')).toEqual(['-p', '--output-format', 'stream-json', '--verbose', '--disable-slash-commands', '--strict-mcp-config'])
    expect(buildCliArgs(config({ kind: 'cli', command: 'codex', args: ['exec'] }), undefined, 'P')).toEqual(['exec'])
  })

  it('edits only with permission, a project folder and edit args', () => {
    const cli = config({ kind: 'cli', command: 'x', editArgs: ['--e'] })
    expect(canEditProject(cli, { allowEdits: true, cwd: '/p' })).toBe(true)
    expect(canEditProject(cli, { allowEdits: false, cwd: '/p' })).toBe(false)
    expect(canEditProject(cli, { allowEdits: true })).toBe(false)
    expect(canEditProject({ ...cli, editArgs: [] }, { allowEdits: true, cwd: '/p' })).toBe(false)
    expect(canEditProject({ ...cli, editArgs: undefined }, { allowEdits: true, cwd: '/p' })).toBe(false)
    expect(canEditProject({ ...cli, kind: 'openai-compatible' }, { allowEdits: true, cwd: '/p' })).toBe(false)
  })

  it('gives the tool the edit args on an attended run and no proposal rule', async () => {
    const cwd = await tempDir()
    const command = await script('echo "args=$@"; cat')
    const provider = new CliProvider(config({ kind: 'cli', command, args: ['-p'], editArgs: ['--allow-edits'] }))
    const { text } = await collect(provider, 'do it', { system: 'SYS', cwd, allowEdits: true })
    expect(text).toContain('args=-p --allow-edits')
    expect(text).toContain('SYS\n\n---\n\ndo it')
    expect(text).not.toContain(READ_ONLY_RULE)
  })

  it('keeps the tool read-only and tells it to propose files otherwise', async () => {
    const cwd = await tempDir()
    const command = await script('echo "args=$@"; cat')
    const provider = new CliProvider(config({ kind: 'cli', command, args: ['-p'], editArgs: ['--allow-edits'] }))
    for (const extra of [{ cwd }, { cwd, allowEdits: false }]) {
      const { text } = await collect(provider, 'do it', extra)
      expect(text).toContain('args=-p\n')
      expect(text).toContain(READ_ONLY_RULE)
      expect(text).toContain('file=src/example.ts')
    }
    expect((await collect(provider, 'do it', { cwd, system: 'SYS' })).text).toMatch(/SYS\n\nYou cannot modify files/)
    // Without a project folder there is nothing to edit and nothing to refuse: the prompt is left as it was.
    const bare = (await collect(provider, 'do it', { allowEdits: true })).text
    expect(bare).toContain('args=-p\n')
    expect(bare).not.toContain(READ_ONLY_RULE)
  })

  it('tells a review to read and judge, not to propose files (ADR-0115)', async () => {
    const cwd = await tempDir()
    const command = await script('echo "args=$@"; cat')
    const provider = new CliProvider(config({ kind: 'cli', command, args: ['-p'], editArgs: ['--allow-edits'] }))
    const { text } = await collect(provider, 'judge it', { cwd, allowEdits: false, proposeFiles: false })
    expect(text).toContain('args=-p\n')
    expect(text).toContain(READ_ONLY_REVIEW_RULE)
    expect(text).not.toContain(READ_ONLY_RULE)
    expect(text).not.toContain('file=src/example.ts')
  })

  it('pipes the prompt on stdin and streams stdout, running in the given cwd', async () => {
    const cwd = await tempDir()
    const command = await script('echo "cwd=$(pwd)"; cat')
    const provider = new CliProvider(config({ kind: 'cli', command, args: [] }))
    const { text } = await collect(provider, 'from-stdin', { system: 'SYS', cwd })
    expect(text).toContain('cwd=')
    expect(text).toContain('SYS')
    expect(text).toContain('from-stdin')
  })

  it('passes the model flag and prompt argument', async () => {
    const command = await script('echo "$@"')
    const provider = new CliProvider(config({ kind: 'cli', command, args: ['-p'], modelFlag: '--model', promptVia: 'arg' }))
    const { text } = await collect(provider, 'hello')
    expect(text.trim()).toBe('-p --model m hello')
  })

  it('reports non-zero exits with stderr and missing binaries with guidance', async () => {
    const command = await script('echo "bad credentials" >&2; exit 3')
    await expect(collect(new CliProvider(config({ kind: 'cli', command })))).rejects.toThrow(/code 3:\nbad credentials/)
    await expect(collect(new CliProvider(config({ kind: 'cli', command: 'definitely-not-installed-xyz' })))).rejects.toThrow(/not found.*Settings/)
  })

  it('kills the process on abort and on timeout', async () => {
    const command = await script('sleep 30')
    const controller = new AbortController()
    setTimeout(() => controller.abort(), 100)
    await expect(collect(new CliProvider(config({ kind: 'cli', command })), 'x', { signal: controller.signal })).rejects.toMatchObject({ code: 'cancelled' })
    await expect(collect(new CliProvider(config({ kind: 'cli', command, timeoutSec: 1 })))).rejects.toMatchObject({ code: 'timeout' })
  }, 20_000)

  it('counts the time limit as silence: a tool that keeps writing is never cut off (ADR-0076)', async () => {
    // Four seconds in all against a one second limit, but never a full second without a line.
    const busy = await script('for i in 1 2 3 4 5 6 7 8; do echo "step $i"; sleep 0.5; done')
    const { text } = await collect(new CliProvider(config({ kind: 'cli', command: busy, timeoutSec: 1 })))
    expect(text).toContain('step 8')
    const quiet = await script('echo start; sleep 30')
    await expect(collect(new CliProvider(config({ kind: 'cli', command: quiet, timeoutSec: 1 })))).rejects.toThrow(/stopped responding: no output for 1s/)
  }, 20_000)
})
