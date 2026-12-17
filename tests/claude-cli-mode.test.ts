import { describe, expect, it } from 'vitest'
import { ProviderConfigSchema, type ProviderConfig } from '../src/shared/domain'
import { claudeModeArgs } from '../src/core/providers/cli'

const claude = (over: Partial<ProviderConfig> = {}): ProviderConfig =>
  ProviderConfigSchema.parse({ id: 'claude-cli', name: 'Claude CLI', kind: 'cli', command: 'claude', args: ['-p', '-'], promptVia: 'stdin', ...over })

describe('the Claude CLI’s permission mode and settings sources (ADR-0140)', () => {
  it('runs a call that may not edit in dontAsk, so the person’s own default mode cannot let it act', () => {
    expect(claudeModeArgs(claude(), ['-p', '-'], { edits: false, unattended: false })).toEqual(['-p', '--permission-mode', 'dontAsk', '-'])
  })
  it('leaves a call that edits with the provider’s own edit mode', () => {
    expect(claudeModeArgs(claude(), ['-p', '--permission-mode', 'acceptEdits', '-'], { edits: true, unattended: false })).toEqual(['-p', '--permission-mode', 'acceptEdits', '-'])
  })
  it('never loads the folder’s own settings files when nobody is watching', () => {
    expect(claudeModeArgs(claude(), ['-p', '--permission-mode', 'acceptEdits'], { edits: true, unattended: true })).toEqual(['-p', '--permission-mode', 'acceptEdits', '--setting-sources', 'user'])
    expect(claudeModeArgs(claude(), ['-p', '-'], { edits: false, unattended: true })).toEqual(['-p', '--permission-mode', 'dontAsk', '--setting-sources', 'user', '-'])
  })
  it('keeps a flag the person put in the provider’s arguments, and leaves other CLIs alone', () => {
    expect(claudeModeArgs(claude(), ['-p', '--permission-mode=plan', '--setting-sources', 'user,project'], { edits: false, unattended: true })).toEqual(['-p', '--permission-mode=plan', '--setting-sources', 'user,project'])
    const codex = ProviderConfigSchema.parse({ id: 'codex-cli', name: 'Codex', kind: 'cli', command: 'codex', args: ['exec', '-'] })
    expect(claudeModeArgs(codex, ['exec', '-'], { edits: false, unattended: true })).toEqual(['exec', '-'])
  })
})
