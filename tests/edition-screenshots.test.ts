import { describe, expect, it } from 'vitest'
import { isPng, shotFileName, shotFolder, shotLink, withScreenshots } from '@autopilot/shared/screenshots'

const SHA = 'c'.repeat(40)

describe('screenshots in a pull request description', () => {
  it('builds links only from checked parts, pinned to a commit', () => {
    expect(shotLink('github.com', 'acme/api', SHA, 'ENG-1/run_1/verify-1-ui-run-1.png')).toBe(`https://github.com/acme/api/blob/${SHA}/ENG-1/run_1/verify-1-ui-run-1.png?raw=true`)
    expect(shotLink('github.com', 'acme/api', 'main', 'a/b.png')).toBeUndefined()
    expect(shotLink('github.com', 'acme/api', SHA, '../x/b.png')).toBeUndefined()
    expect(shotLink('evil.com/x', 'acme/api', SHA, 'a/b.png')).toBeUndefined()
    expect(shotLink('github.com', 'acme/api"onerror', SHA, 'a/b.png')).toBeUndefined()
  })
  it('names files and folders safely', () => {
    expect(shotFileName('verify#1/ui-run-1.png')).toBe('verify-1-ui-run-1.png')
    expect(shotFileName('###.png')).toBeUndefined()
    expect(shotFolder('ENG-1', 'run_abc')).toBe('ENG-1/run_abc')
    expect(shotFolder('../x', 'run')).toBeUndefined()
  })
  it('accepts only PNG data', () => {
    expect(isPng(Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]))).toBe(true)
    expect(isPng(Buffer.from('<svg onload=alert(1)>'))).toBe(false)
  })
  it('puts in one section, replaces it on the next run, and leaves the rest of the description alone', () => {
    const first = withScreenshots('Plan of the task.', [{ name: 'a.png', url: 'https://github.com/x/y/blob/s/a.png?raw=true' }], 'run_1')
    expect(first).toContain('Plan of the task.')
    expect(first).toContain('![a.png](https://github.com/x/y/blob/s/a.png?raw=true)')
    const second = withScreenshots(`${first}\nA note a person added.`, [{ name: 'b.png', url: 'https://github.com/x/y/blob/t/b.png?raw=true' }], 'run_2')
    expect(second.match(/### Screenshots/g)).toHaveLength(1)
    expect(second).not.toContain('a.png')
    expect(second).toContain('b.png')
    expect(second).toContain('A note a person added.')
    expect(withScreenshots(second, [], 'x')).not.toContain('Screenshots')
  })
})
