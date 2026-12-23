import { chmod, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { ProviderConfigSchema, type CommandAccess, type ProviderConfig } from '../src/shared/domain'
import { PERMISSION_TOOL, commandAccessArgs, describeToolCall, isClaudeCli, permissionSettings } from '../src/core/providers/command-access'
import { MAX_ASK_TEXT } from '../src/core/policy/ask-text'
import { activeCommandAccess, buildCliArgs, CliProvider } from '../src/core/providers/cli'
import type { PermissionAnswer, PermissionAsk } from '../src/core/providers/types'
import { tempDir } from './helpers'

const access = (level: CommandAccess['level'], extra: Partial<CommandAccess> = {}): CommandAccess => ({ level, allowed: [], ask: [], ...extra })

describe('permission rules', () => {
  it('adds no rules at the edits level', () => {
    expect(permissionSettings(access('edits', { allowed: ['pnpm test'], ask: ['git push'] }))).toBeUndefined()
    expect(commandAccessArgs(access('edits'), { mcpConfigFile: '/x/mcp.json' })).toEqual([])
  })

  it('allows each listed command and anything that continues it after a space, and asks for the ask-first ones', () => {
    const settings = permissionSettings(access('allowed', { allowed: ['pnpm test', ' ', 'pnpm test'], ask: ['git push'] }))
    expect(settings).toEqual({
      permissions: { allow: ['Bash(pnpm test)', 'Bash(pnpm test *)'], ask: ['Bash(git push)', 'Bash(git push *)'] }
    })
  })

  it('allows every shell command and the web at the everything level, and still asks for the ask-first list', () => {
    expect(permissionSettings(access('all', { allowed: ['ignored'], ask: ['sudo'] }))).toEqual({
      permissions: { allow: ['Bash', 'WebFetch', 'WebSearch'], ask: ['Bash(sudo)', 'Bash(sudo *)'] }
    })
    expect(permissionSettings(access('all'))?.permissions.ask).toEqual([])
  })

  it('passes the rules as --settings, and the bridge flags only when there is a bridge', () => {
    const rules = JSON.stringify(permissionSettings(access('allowed', { allowed: ['ls'] })))
    expect(commandAccessArgs(access('allowed', { allowed: ['ls'] }))).toEqual(['--settings', rules])
    expect(commandAccessArgs(access('allowed', { allowed: ['ls'] }), { mcpConfigFile: '/tmp/fl-x/mcp.json' })).toEqual([
      '--settings',
      rules,
      '--mcp-config=/tmp/fl-x/mcp.json',
      '--permission-prompt-tool',
      PERMISSION_TOOL
    ])
    expect(PERMISSION_TOOL).toBe('mcp__forgeloop_approval__approve')
  })

  it('knows which providers are the Claude CLI', () => {
    expect(isClaudeCli({ id: 'claude-cli', kind: 'cli', command: 'whatever' })).toBe(true)
    expect(isClaudeCli({ id: 'mine', kind: 'cli', command: '/opt/bin/claude' })).toBe(true)
    expect(isClaudeCli({ id: 'mine', kind: 'cli', command: 'C:\\tools\\claude.exe' })).toBe(true)
    expect(isClaudeCli({ id: 'codex-cli', kind: 'cli', command: 'codex' })).toBe(false)
    expect(isClaudeCli({ id: 'mine', kind: 'cli', command: 'claude-wrapper' })).toBe(false)
    expect(isClaudeCli({ id: 'claude-cli', kind: 'anthropic-api' })).toBe(false)
  })

  it('describes a tool call with the model’s own text, whole however long it is', () => {
    expect(describeToolCall('Bash', { command: 'pnpm test --run' })).toBe('pnpm test --run')
    expect(describeToolCall('Write', { file_path: '/p/a.ts', content: 'x' })).toBe('/p/a.ts')
    expect(describeToolCall('WebFetch', { url: 'https://example.com' })).toBe('https://example.com')
    expect(describeToolCall('Other', { a: 1 })).toBe('{"a":1}')
    expect(describeToolCall('Bash', undefined)).toBe('Bash')
    for (const size of [2001, MAX_ASK_TEXT, MAX_ASK_TEXT + 1, 1_000_000]) {
      const command = `${'x'.repeat(size - 9)}\ngit push`
      expect(describeToolCall('Bash', { command })).toBe(command)
    }
  })
})

const provider = (extra: Partial<ProviderConfig> = {}): ProviderConfig =>
  ProviderConfigSchema.parse({ id: 'claude-cli', name: 'Claude CLI', kind: 'cli', command: 'x', args: ['-p'], editArgs: ['--permission-mode', 'acceptEdits'], ...extra })

describe('command access in a CLI run', () => {
  it('puts the command arguments after the edit arguments, ahead of a trailing stdin marker', () => {
    const extra = ['--settings', '{}']
    expect(buildCliArgs(provider(), undefined, 'P', true, extra)).toEqual(['-p', '--disable-slash-commands', '--strict-mcp-config', '--output-format', 'stream-json', '--verbose', '--permission-mode', 'acceptEdits', '--settings', '{}'])
    expect(buildCliArgs(provider({ args: ['exec', '-'] }), undefined, 'P', true, extra)).toEqual(['exec', '--disable-slash-commands', '--strict-mcp-config', '--output-format', 'stream-json', '--verbose', '--permission-mode', 'acceptEdits', '--settings', '{}', '-'])
    expect(buildCliArgs(provider(), undefined, 'P', false, extra)).toEqual(['-p', '--disable-slash-commands', '--strict-mcp-config', '--output-format', 'stream-json', '--verbose'])
  })

  it('applies only to the Claude CLI that may edit, above the edits level', () => {
    const run = { allowEdits: true, cwd: '/p', commandAccess: access('all') }
    expect(activeCommandAccess(provider(), run)).toEqual(access('all'))
    expect(activeCommandAccess(provider(), { ...run, commandAccess: access('edits') })).toBeUndefined()
    expect(activeCommandAccess(provider(), { ...run, commandAccess: undefined })).toBeUndefined()
    expect(activeCommandAccess(provider(), { ...run, allowEdits: false })).toBeUndefined()
    expect(activeCommandAccess(provider(), { ...run, cwd: undefined })).toBeUndefined()
    expect(activeCommandAccess(provider({ editArgs: [] }), run)).toBeUndefined()
    expect(activeCommandAccess(provider({ id: 'codex-cli', command: 'codex' }), run)).toBeUndefined()
  })
})

/** A fake `claude`: prints its arguments and, when given a bridge, asks each of `asks` through it like the real CLI's permission prompt. */
async function fakeClaude(asks: string[] = [], opts: { sleepMs?: number } = {}): Promise<string> {
  const dir = await tempDir('aif-fake-claude-')
  const file = join(dir, 'fake-claude.cjs')
  await writeFile(
    file,
    `#!${process.execPath}
const fs = require('node:fs')
const net = require('node:net')
const args = process.argv.slice(2)
const flag = args.find((a) => a.startsWith('--mcp-config='))
const ask = (server, command) => new Promise((resolve) => {
  const socket = net.createConnection(server.env.FORGELOOP_BRIDGE_SOCKET)
  let buffer = ''
  socket.setEncoding('utf8')
  socket.on('connect', () => socket.write(JSON.stringify({ token: server.env.FORGELOOP_BRIDGE_TOKEN, tool: 'Bash', input: { command } }) + '\\n'))
  socket.on('data', (d) => { buffer += d; if (buffer.includes('\\n')) { socket.destroy(); resolve(buffer.trim()) } })
})
;(async () => {
  fs.readFileSync(0)
  console.log('args=' + JSON.stringify(args))
  if (flag) {
    const file = flag.slice('--mcp-config='.length)
    console.log('config=' + file)
    const server = JSON.parse(fs.readFileSync(file, 'utf8')).mcpServers.forgeloop_approval
    for (const command of ${JSON.stringify(asks)}) console.log('answer[' + command + ']=' + (await ask(server, command)))
  }
  await new Promise((r) => setTimeout(r, ${opts.sleepMs ?? 0}))
})()
`
  )
  await chmod(file, 0o755)
  return file
}

async function run(command: string, request: Partial<Parameters<CliProvider['generate']>[0]>, bridge?: boolean, extra: Partial<ProviderConfig> = {}) {
  const cwd = await tempDir('aif-proj-')
  const cli = new CliProvider(provider({ command, ...extra }), bridge ? { execPath: process.execPath, script: '/unused.mjs' } : undefined)
  let text = ''
  for await (const chunk of cli.generate({ prompt: 'hi', cwd, allowEdits: true, signal: new AbortController().signal, ...request })) if (chunk.type === 'text') text += chunk.text
  const argv = JSON.parse(/args=(.*)/.exec(text)?.[1] ?? 'null') as string[] | null
  return { text, argv }
}

describe('a CLI provider with command access', () => {
  it('starts the Claude CLI with the rules, but no bridge when the app has none to offer', async () => {
    const command = await fakeClaude()
    const { argv } = await run(command, { commandAccess: access('allowed', { allowed: ['pnpm test'], ask: ['git push'] }) })
    expect(argv?.slice(0, 8)).toEqual(['-p', '--disable-slash-commands', '--strict-mcp-config', '--output-format', 'stream-json', '--verbose', '--permission-mode', 'acceptEdits'])
    expect(argv?.[8]).toBe('--settings')
    expect(JSON.parse(argv?.[9] ?? '{}')).toEqual({
      permissions: { allow: ['Bash(pnpm test)', 'Bash(pnpm test *)'], ask: ['Bash(git push)', 'Bash(git push *)'] }
    })
    expect(argv?.some((a) => a.startsWith('--mcp-config'))).toBe(false)
    expect(argv).not.toContain('--permission-prompt-tool')
  })

  it('adds nothing at the edits level, without edit permission, or for another CLI', async () => {
    const command = await fakeClaude()
    for (const [request, extra] of [
      [{ commandAccess: access('edits') }, {}],
      [{ commandAccess: access('all'), allowEdits: false }, {}],
      [{ commandAccess: access('all') }, { id: 'codex-cli', command }]
    ] as const) {
      const { argv } = await run(command, request, true, extra)
      expect(argv?.includes('--settings')).toBe(false)
      expect(argv?.some((a) => a.startsWith('--mcp-config'))).toBe(false)
    }
  })

  it('needs an answer-giver to use the bridge', async () => {
    const command = await fakeClaude()
    const { argv } = await run(command, { commandAccess: access('all') }, true)
    expect(argv?.includes('--settings')).toBe(true)
    expect(argv?.some((a) => a.startsWith('--mcp-config'))).toBe(false)
  })

  it('sends the tool’s questions to the user and carries each answer back', async () => {
    const command = await fakeClaude(['pnpm test', 'rm -rf build'])
    const asked: PermissionAsk[] = []
    const onPermission = async (ask: PermissionAsk): Promise<PermissionAnswer> => {
      asked.push(ask)
      return ask.text === 'pnpm test' ? { allow: true } : { allow: false, reason: 'not that one' }
    }
    const { text, argv } = await run(command, { commandAccess: access('all', { ask: ['rm -rf'] }), onPermission }, true)
    expect(asked).toEqual([
      { tool: 'Bash', text: 'pnpm test' },
      { tool: 'Bash', text: 'rm -rf build' }
    ])
    expect(text).toContain('answer[pnpm test]={"allow":true}')
    expect(text).toContain('answer[rm -rf build]={"allow":false,"message":"not that one"}')
    expect(argv).toContain('--permission-prompt-tool')
    expect(argv).toContain(PERMISSION_TOOL)
  })

  it('carries a long command through the bridge without losing its end', async () => {
    const long = `echo ${'x'.repeat(MAX_ASK_TEXT)}; git push`
    const command = await fakeClaude([long])
    const asked: string[] = []
    const onPermission = async (ask: PermissionAsk): Promise<PermissionAnswer> => (asked.push(ask.text), { allow: false })
    await run(command, { commandAccess: access('all'), onPermission }, true)
    expect(asked).toEqual([long])
  })

  it('does not count the time a question waits against the time limit', async () => {
    const command = await fakeClaude(['pnpm test'])
    const onPermission = async (): Promise<PermissionAnswer> => {
      await new Promise((r) => setTimeout(r, 1500))
      return { allow: true }
    }
    const { text } = await run(command, { commandAccess: access('all'), onPermission }, true, { timeoutSec: 1 })
    expect(text).toContain('answer[pnpm test]={"allow":true}')
  })

  it('still stops a tool that runs too long on its own', async () => {
    const command = await fakeClaude([], { sleepMs: 20_000 })
    await expect(run(command, { commandAccess: access('all'), onPermission: async () => ({ allow: true }) }, true, { timeoutSec: 1 })).rejects.toThrow(/stopped responding/)
  }, 15_000)

  it('removes its private folder when the call is over', async () => {
    const command = await fakeClaude(['ls'])
    const { text } = await run(command, { commandAccess: access('all'), onPermission: async () => ({ allow: true }) }, true)
    const file = /config=(.*)/.exec(text)?.[1]
    expect(file).toBeTruthy()
    await expect(stat(file as string)).rejects.toThrow()
  })
})
