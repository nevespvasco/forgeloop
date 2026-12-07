import { mkdir, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { isCredentialPath, MAX_STAGED_FILE_BYTES, StagingOverlay } from '../src/core/acp/overlay'
import { argvOf, TerminalManager } from '../src/core/acp/terminals'
import { tempDir } from './helpers'

const none = { alreadyStaged: new Set<string>(), stepBytes: 0 }

describe('the staging overlay (ADR-0054)', () => {
  it('reads staged text before the workspace, by absolute or relative path, with line and limit', async () => {
    const dir = await tempDir('aif-ov-')
    await writeFile(join(dir, 'a.txt'), 'one\ntwo\nthree')
    const ov = new StagingOverlay(dir)
    expect(await ov.read(join(dir, 'a.txt'))).toBe('one\ntwo\nthree')
    expect(await ov.read('a.txt', { line: 2, limit: 1 })).toBe('two')
    ov.stage('a.txt', 'changed', none)
    expect(await ov.read('a.txt')).toBe('changed')
  })

  it('refuses paths that leave the workspace, links, credentials and oversized files', async () => {
    const dir = await tempDir('aif-ov-')
    const other = await tempDir('aif-ov-out-')
    await writeFile(join(other, 'secret.txt'), 'x')
    await symlink(join(other, 'secret.txt'), join(dir, 'link.txt'))
    await symlink(other, join(dir, 'linkdir'))
    await writeFile(join(dir, '.env'), 'T=1')
    const ov = new StagingOverlay(dir)
    for (const bad of ['../x', '/etc/passwd', 'a/../../x', 'a\\b']) expect(() => ov.toRelative(bad), bad).toThrow()
    await expect(ov.read('link.txt')).rejects.toThrow(/symbolic link/)
    await expect(ov.read('linkdir/secret.txt')).rejects.toThrow()
    await expect(ov.read('.env')).rejects.toThrow(/Credential/)
    expect(() => ov.stage('.env.local', 'x', none)).toThrow(/Credential/)
    expect(() => ov.stage('big.txt', 'x'.repeat(MAX_STAGED_FILE_BYTES + 1), none)).toThrow(/too large/)
    expect(isCredentialPath('.env.example')).toBe(false)
    expect(isCredentialPath('deploy/server.pem')).toBe(true)
  })

  it('caps how many files a step may stage, counting a rewrite once', () => {
    const ov = new StagingOverlay('/tmp')
    const staged = new Set<string>()
    ov.stage('a', '1', { maxFilesPerStep: 2, alreadyStaged: staged, stepBytes: 0 })
    staged.add('a')
    ov.stage('a', '2', { maxFilesPerStep: 2, alreadyStaged: staged, stepBytes: 1 })
    ov.stage('b', '1', { maxFilesPerStep: 2, alreadyStaged: staged, stepBytes: 1 })
    staged.add('b')
    expect(() => ov.stage('c', '1', { maxFilesPerStep: 2, alreadyStaged: staged, stepBytes: 2 })).toThrow(/at most 2 files/)
  })
})

describe('terminals run for an agent (ADR-0054)', () => {
  const limits = { timeoutSec: 30, outputLimitBytes: 10_000 }

  it('splits a bare command line into words and never uses a shell', async () => {
    expect(argvOf({ command: 'npm run test' })).toEqual(['npm', 'run', 'test'])
    expect(argvOf({ command: 'node', args: ['-e', '1 2'] })).toEqual(['node', '-e', '1 2'])
    const dir = await tempDir('aif-term-')
    const t = new TerminalManager(dir, limits)
    const id = await t.create({ command: 'echo a; echo b' }, new AbortController().signal)
    await t.waitForExit(id)
    expect(t.output(id)).toMatchObject({ output: 'a; echo b\n', exitStatus: { exitCode: 0 } })
    await t.dispose()
  })

  it('keeps the working folder inside the workspace', async () => {
    const dir = await tempDir('aif-term-')
    await mkdir(join(dir, 'sub'))
    const t = new TerminalManager(dir, limits)
    await expect(t.create({ command: 'pwd', cwd: '/' }, new AbortController().signal)).rejects.toThrow(/outside the workspace/)
    await expect(t.create({ command: 'pwd', cwd: '../' }, new AbortController().signal)).rejects.toThrow()
    const id = await t.create({ command: 'pwd', cwd: 'sub' }, new AbortController().signal)
    await t.waitForExit(id)
    expect(t.output(id).output.trim().endsWith('/sub')).toBe(true)
    await t.dispose()
  })

  it('caps output, and stops what is still running when the step ends', async () => {
    const dir = await tempDir('aif-term-')
    const t = new TerminalManager(dir, { timeoutSec: 30, outputLimitBytes: 100 })
    const big = await t.create({ command: 'node', args: ['-e', 'console.log("x".repeat(5000))'] }, new AbortController().signal)
    await t.waitForExit(big)
    expect(t.output(big).truncated).toBe(true)
    expect(Buffer.byteLength(t.output(big).output)).toBeLessThanOrEqual(100)
    const long = await t.create({ command: 'node', args: ['-e', 'setTimeout(()=>{},60000)'] }, new AbortController().signal)
    const started = Date.now()
    await t.dispose()
    expect(Date.now() - started).toBeLessThan(10_000)
    expect(() => t.output(long)).toThrow()
  })
})
