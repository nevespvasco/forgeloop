import { describe, expect, it } from 'vitest'
import { highlightLanguage } from '../src/renderer/src/lib/codeLanguage'

describe('code languages (ADR-0084)', () => {
  it('maps the common names of the four highlighted languages', () => {
    expect(['ts', 'tsx', 'TypeScript'].map(highlightLanguage)).toEqual(['ts', 'ts', 'ts'])
    expect(['js', 'jsx', 'javascript', 'mjs'].map(highlightLanguage)).toEqual(['js', 'js', 'js', 'js'])
    expect(['json', 'jsonc'].map(highlightLanguage)).toEqual(['json', 'json'])
    expect(['bash', 'sh', 'shell', 'zsh'].map(highlightLanguage)).toEqual(['bash', 'bash', 'bash', 'bash'])
  })

  it('has nothing for other languages or for no language, so those blocks stay plain', () => {
    expect(['python', 'diff', 'rust', '', ' '].map(highlightLanguage)).toEqual([undefined, undefined, undefined, undefined, undefined])
    expect(highlightLanguage(undefined)).toBeUndefined()
  })
})
