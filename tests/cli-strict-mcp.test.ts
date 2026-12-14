import { describe, expect, it } from 'vitest'
import { ProviderConfigSchema, type ProviderConfig } from '../src/shared/domain'
import { buildCliArgs } from '../src/core/providers/cli'

const config = (extra: Partial<ProviderConfig>): ProviderConfig =>
  ProviderConfigSchema.parse({ id: 'claude-cli', name: 'Claude CLI', kind: 'cli', command: 'claude', args: ['-p', '--output-format', 'text'], modelFlag: '--model', ...extra })

const count = (args: string[], flag: string): number => args.filter((a) => a === flag).length

describe('the Claude CLI loads only the MCP servers the app gives it', () => {
  // Measured on one trivial call with the installed CLI: 22,965 tokens written to the cache without the flag, 6,412 with it.
  it('always asks for strict MCP config, so the servers of the user and of the project are not started or described to the model', () => {
    expect(count(buildCliArgs(config({}), 'opus', 'P'), '--strict-mcp-config')).toBe(1)
    expect(count(buildCliArgs(config({}), 'opus', 'P', true), '--strict-mcp-config')).toBe(1)
  })
  it('adds it once when the saved provider already has it', () => {
    expect(count(buildCliArgs(config({ args: ['-p', '--strict-mcp-config'] }), undefined, 'P'), '--strict-mcp-config')).toBe(1)
  })
  it('keeps it ahead of a trailing stdin marker', () => {
    const args = buildCliArgs(config({ args: ['-p', '-'] }), undefined, 'P')
    expect(args.at(-1)).toBe('-')
    expect(args.indexOf('--strict-mcp-config')).toBeGreaterThanOrEqual(0)
    expect(args.indexOf('--strict-mcp-config')).toBeLessThan(args.length - 1)
  })
  it('leaves the approval bridge in place: its own MCP config still reaches the CLI', () => {
    const args = buildCliArgs(config({ editArgs: ['--permission-mode', 'acceptEdits'] }), undefined, 'P', true, ['--mcp-config=/x/mcp.json', '--permission-prompt-tool', 'mcp__forgeloop_approval__approve'])
    expect(args).toContain('--mcp-config=/x/mcp.json')
    expect(args).toContain('--strict-mcp-config')
  })
  it('leaves other command-line models alone', () => {
    expect(buildCliArgs(config({ id: 'codex-cli', command: 'codex', args: ['exec'] }), undefined, 'P')).toEqual(['exec'])
  })
})
