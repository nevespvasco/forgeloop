import { describe, expect, it } from 'vitest'
import {
  BUILTIN_CONTEXT_IGNORE,
  SECRET_IGNORE_PATTERNS,
  effectiveIgnore,
  STANDARD_EXCLUDE,
  isSecretPattern,
  missingStandardExcludes,
  missingSecretPatterns,
  stripSecretDefaults
} from '../src/shared/context-defaults'
import { SettingsSchema, ContextConfigSchema } from '../src/shared/domain'

describe('standard exclusions', () => {
  it('are not already covered by the built-in ignore list, and are reported when missing', () => {
    for (const pattern of STANDARD_EXCLUDE) expect(BUILTIN_CONTEXT_IGNORE).not.toContain(pattern)
    expect(missingStandardExcludes([])).toEqual([...STANDARD_EXCLUDE])
    expect(missingStandardExcludes(['dist', ...STANDARD_EXCLUDE])).toEqual([])
    expect(missingStandardExcludes(['*.map', 'x'])).not.toContain('*.map')
  })
})

describe('context ignore defaults', () => {
  it('uses the built-in list until the app list is edited, minus what a factory switched off', () => {
    expect(effectiveIgnore(undefined)).toEqual([...BUILTIN_CONTEXT_IGNORE])
    expect(effectiveIgnore(undefined, ['vendor/'])).not.toContain('vendor/')
    expect(effectiveIgnore(['a', 'b'], ['b'])).toEqual(['a'])
  })

  it('covers the credential patterns, and reports the ones a list leaves out', () => {
    expect(missingSecretPatterns(BUILTIN_CONTEXT_IGNORE)).toEqual([])
    expect(missingSecretPatterns(effectiveIgnore(undefined, ['.env', '*.pem']))).toEqual(['.env', '*.pem'])
    expect(missingSecretPatterns(['node_modules/'])).toEqual([...SECRET_IGNORE_PATTERNS])
  })

  it('tells credential patterns apart and strips them from imported switches', () => {
    expect(isSecretPattern('.env')).toBe(true)
    expect(isSecretPattern('!.env.example')).toBe(false)
    expect(isSecretPattern('vendor/')).toBe(false)
    expect(stripSecretDefaults(['.env', 'vendor/', 'id_rsa*', '!.env.example'])).toEqual(['vendor/', '!.env.example'])
  })

  it('stays additive in the persisted shapes', () => {
    expect(SettingsSchema.parse({}).contextIgnore).toBeUndefined()
    expect(ContextConfigSchema.parse({}).disabledDefaults).toBeUndefined()
    expect(SettingsSchema.safeParse({ contextIgnore: ['a'.repeat(201)] }).success).toBe(false)
    expect(SettingsSchema.safeParse({ contextIgnore: Array.from({ length: 201 }, (_, i) => `p${i}`) }).success).toBe(false)
    expect(SettingsSchema.safeParse({ contextIgnore: ['', 'x'] }).success).toBe(false)
  })
})
