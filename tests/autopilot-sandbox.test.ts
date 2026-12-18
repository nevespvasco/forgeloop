import { mkdir, readFile, readdir, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { CommandAccess } from '../src/shared/domain'
import { CommandAccessSchema } from '../src/shared/domain'
import {
  SANDBOX_ASK_COMMANDS,
  SANDBOX_REGISTRY_DOMAINS,
  SCRATCH_ENV,
  commandAccessArgs,
  permissionSettings,
  sandboxEnv,
  sandboxHiddenEnv,
  sandboxScratchFor,
  sandboxSettings
} from '../src/core/providers/command-access'
import { sandboxAvailable } from '../src/core/providers/cli'
import { gitCommonDir, sandboxReadable } from '../src/core/providers/sandbox-reads'
import { resolveRunAccess } from '../src/core/engine/run-access'
import { buildTaskFactory, commandNotice, editionCommandAccess } from '../src/core/editions/autopilot/factory-builder'
import { removeScratch } from '../src/core/editions/autopilot/env'
import { sandboxRecordReason } from '../src/editions/autopilot/shared/review-fix'
import { defaultProjectConfig } from '../src/editions/autopilot/shared/types'
import { tempDir } from './helpers'

const sandboxed: CommandAccess = { level: 'allowed', allowed: ['npm test'], ask: ['git push'], sandbox: true }
const commands = { install: ['npm', 'ci'], lint: ['npm', 'run', 'lint'], test: ['npm', 'test'], source: 'package.json' }
const input = {
  projectId: 'p1', worktreeRoot: '/tmp/wt', projectPath: '/tmp/p', config: { ...defaultProjectConfig(), integrationBranch: 'develop' }, commands,
  task: { id: 'MR-1', title: 'Fix the sample' }, size: 'S' as const
}

describe('the CLI sandbox settings (ADR-0158)', () => {
  it('sets every value that would otherwise run a command outside the sandbox', () => {
    const s = sandboxSettings('/work/tree/')
    expect(s).toMatchObject({ enabled: true, failIfUnavailable: true, autoAllowBashIfSandboxed: true, allowUnsandboxedCommands: false })
    expect(s.network.allowedDomains).toEqual([...SANDBOX_REGISTRY_DOMAINS])
    expect(s.filesystem.denyRead).toContain('/work/tree/.env')
    for (const secret of ['~/.npmrc', '~/.config/gh', '~/.git-credentials']) expect(s.filesystem.denyRead).toContain(secret)
  })

  it('lets it write only in a scratch folder next to the working folder, never inside it', () => {
    expect(sandboxScratchFor('/w/task-1/')).toBe('/w/task-1.forgeloop-tmp')
    expect(sandboxSettings('/w/task-1').filesystem.allowWrite).toEqual(['/w/task-1.forgeloop-tmp'])
  })

  it('hides the variables that hold a credential, by name only', () => {
    const hidden = sandboxHiddenEnv(['PATH', 'HOME', 'MY_SERVICE_TOKEN', 'DB_PASSWORD', 'STRIPE_API_KEY', 'not a name=1', 'LANG'])
    expect(hidden).toEqual(expect.arrayContaining(['NPM_TOKEN', 'GITHUB_TOKEN', 'ANTHROPIC_API_KEY', 'MY_SERVICE_TOKEN', 'DB_PASSWORD', 'STRIPE_API_KEY']))
    for (const kept of ['PATH', 'HOME', 'LANG', 'not a name=1']) expect(hidden).not.toContain(kept)
    const s = sandboxSettings('/w', ['MY_SERVICE_TOKEN'])
    expect(s.credentials.envVars).toContainEqual({ name: 'MY_SERVICE_TOKEN', mode: 'deny' })
    expect(JSON.stringify(s)).not.toContain('=')
  })

  it('starts the CLI with the scratch folder named and the package caches moved into it', () => {
    expect(sandboxEnv('/w/t.forgeloop-tmp')).toEqual({
      [SCRATCH_ENV]: '/w/t.forgeloop-tmp',
      npm_config_cache: '/w/t.forgeloop-tmp/.npm',
      YARN_CACHE_FOLDER: '/w/t.forgeloop-tmp/.yarn',
      PIP_CACHE_DIR: '/w/t.forgeloop-tmp/.pip'
    })
  })

  it('adds the sandbox only when the run gives a folder for it, and keeps the ask list, publishing included', () => {
    expect(permissionSettings(sandboxed)?.sandbox).toBeUndefined()
    const settings = permissionSettings(sandboxed, { folder: '/w' })
    expect(settings?.sandbox?.enabled).toBe(true)
    expect(settings?.permissions.allow).toEqual(['Bash(npm test)', 'Bash(npm test *)'])
    expect(settings?.permissions.ask).toEqual(expect.arrayContaining(['Bash(git push)', 'Bash(git push *)', 'Bash(npm publish)', 'Bash(npm publish *)']))
    for (const command of SANDBOX_ASK_COMMANDS) expect(settings?.permissions.ask).toContain(`Bash(${command})`)
    const args = commandAccessArgs(sandboxed, undefined, { folder: '/w' })
    expect(JSON.parse(args[1] as string).sandbox.allowUnsandboxedCommands).toBe(false)
  })

  it('never adds rules or a sandbox at the edits level', () => {
    expect(permissionSettings({ ...sandboxed, level: 'edits' }, { folder: '/w' })).toBeUndefined()
  })

  it('knows where the sandbox can start, and on Linux only when bwrap really starts', () => {
    const found = (c: string): string => `/usr/bin/${c}`
    expect(sandboxAvailable('darwin', () => null)).toBe(true)
    expect(sandboxAvailable('linux', found, () => true)).toBe(true)
    expect(sandboxAvailable('linux', found, () => false)).toBe(false)
    expect(sandboxAvailable('linux', (c) => (c === 'bwrap' ? '/usr/bin/bwrap' : null), () => true)).toBe(false)
    expect(sandboxAvailable('win32', found, () => true)).toBe(false)
  })

  it('keeps a stored access without the field as it was', () => {
    expect(CommandAccessSchema.parse({ level: 'allowed', allowed: ['npm test'] }).sandbox).toBeUndefined()
  })
})

describe('only the autopilot runs in the sandbox', () => {
  const resolve = (trigger: Parameters<typeof resolveRunAccess>[0]['trigger']) =>
    resolveRunAccess({ factory: { commandAccess: sandboxed, unattendedCommandAccess: true }, providerAccess: undefined, supported: true, trigger, hasProject: true })

  it('keeps it on an autopilot run', () => {
    expect(resolve('autopilot').commandAccess?.sandbox).toBe(true)
  })

  it('drops it on every other run, which keeps the allowed list', () => {
    for (const trigger of ['manual', 'schedule', 'ci', 'acp', undefined] as const) {
      const access = resolve(trigger).commandAccess
      expect(access?.sandbox).toBeUndefined()
      expect(access?.allowed).toEqual(['npm test'])
    }
  })
})

describe('the autopilot asks for the sandbox where it can start', () => {
  it('keeps the checks on the list either way, so a machine without a sandbox still runs them', () => {
    expect(editionCommandAccess(commands).sandbox).toBeUndefined()
    const access = editionCommandAccess(commands, false, true)
    expect(access.sandbox).toBe(true)
    expect(access.allowed).toEqual(editionCommandAccess(commands).allowed)
  })

  it('tells the agent what the sandbox allows and where its scratch files go', () => {
    const notice = commandNotice(editionCommandAccess(commands, false, true))
    expect(notice).toContain('run any command')
    expect(notice).toContain(`$${SCRATCH_ENV}`)
    expect(notice).toContain('never goes into the pull request')
    expect(notice).toContain('- npm test')
    expect(notice).not.toContain('any other command is refused')
    expect(notice).not.toMatch(/\{\{|\}\}/)
  })

  it('keeps the old notice without a sandbox', () => {
    expect(commandNotice(editionCommandAccess(commands))).toContain('any other command is refused')
  })

  it('builds the task factory with the sandbox only when asked', () => {
    expect(buildTaskFactory(input).commandAccess?.sandbox).toBeUndefined()
    const f = buildTaskFactory({ ...input, sandbox: true })
    expect(f.commandAccess?.sandbox).toBe(true)
    expect(JSON.stringify(f.steps)).toContain(`$${SCRATCH_ENV}`)
  })
})

describe('what the agent makes to try something never reaches the pull request', () => {
  it('puts back the record the sandbox leaves in the worktree, only when the task added it', () => {
    expect(sandboxRecordReason('.claude/.cc-writes', { added: true })).toBeDefined()
    expect(sandboxRecordReason('.claude/.cc-writes/x', { added: true })).toBeDefined()
    expect(sandboxRecordReason('.claude/.cc-writes', { added: false })).toBeUndefined()
    expect(sandboxRecordReason('src/repro.ts', { added: true })).toBeUndefined()
  })

  it('deletes the scratch folder next to the worktree, never the worktree, never following a link', async () => {
    const dir = await tempDir()
    const wt = join(dir, 'wt')
    const outside = join(dir, 'outside')
    await mkdir(wt)
    await mkdir(outside)
    await writeFile(join(wt, 'kept.ts'), 'x')
    await writeFile(join(outside, 'keep.txt'), 'keep')
    const scratch = sandboxScratchFor(wt)
    await mkdir(scratch)
    await writeFile(join(scratch, 'repro.sh'), 'echo')
    await symlink(outside, join(scratch, 'link'))

    await removeScratch(wt)
    expect(await readdir(dir)).toEqual(expect.arrayContaining(['wt', 'outside']))
    expect(await readdir(dir)).not.toContain('wt.forgeloop-tmp')
    expect(await readFile(join(wt, 'kept.ts'), 'utf8')).toBe('x')
    expect(await readFile(join(outside, 'keep.txt'), 'utf8')).toBe('keep')

    await symlink(outside, scratch)
    await removeScratch(wt)
    expect(await readdir(dir)).not.toContain('wt.forgeloop-tmp')
    expect(await readFile(join(outside, 'keep.txt'), 'utf8')).toBe('keep')
    // Nothing there is not an error.
    await removeScratch(wt)
  })
})

describe('reads outside the project are blocked, and only what the tools need is reopened', () => {
  const home = '/home/u'
  const real = (p: string): string => p

  it('blocks reads outside the working folders when the sandbox is on, and not otherwise', () => {
    expect(permissionSettings(sandboxed, { folder: '/w' })?.permissions.blockReadsOutsideWorkingDirectories).toBe(true)
    expect(permissionSettings(sandboxed)?.permissions.blockReadsOutsideWorkingDirectories).toBeUndefined()
    expect(permissionSettings(sandboxed, { folder: '/w', readable: ['/home/u/.nvm/versions/node/v26'] })?.sandbox?.filesystem.allowRead).toEqual(['/home/u/.nvm/versions/node/v26'])
  })

  it('reopens a version manager’s install, but only the bin folder of a wide one, and never the home folder', () => {
    const tools: Record<string, string> = { node: '/home/u/.nvm/versions/node/v26/bin/node', uv: '/home/u/.local/bin/uv', git: '/usr/bin/git' }
    const readable = sandboxReadable('/w', { home, find: (c) => tools[c] ?? null, real, exists: () => false, commonDir: () => undefined })
    expect(readable).toEqual(['/home/u/.nvm/versions/node/v26', '/home/u/.local/bin'])
    expect(readable).not.toContain(home)
    expect(readable).not.toContain('/home/u/.local')
  })

  it('follows a link on the PATH to the real install and keeps the link’s folder', () => {
    const readable = sandboxReadable('/w', {
      home,
      find: (c) => (c === 'pnpm' ? '/home/u/.local/bin/pnpm' : null),
      real: () => '/home/u/.nvm/versions/node/v24/lib/node_modules/corepack/shims/pnpm',
      exists: () => false,
      commonDir: () => undefined
    })
    expect(readable).toEqual(['/home/u/.nvm/versions/node/v24/lib/node_modules/corepack', '/home/u/.local/bin'])
  })

  it('reopens the browser caches that exist and the main repository’s .git', () => {
    const readable = sandboxReadable('/home/u/wt/task', { home, find: () => null, real, exists: (p) => p === '/home/u/.cache/ms-playwright', commonDir: () => '/home/u/code/app/.git' })
    expect(readable).toEqual(['/home/u/.cache/ms-playwright', '/home/u/code/app/.git'])
  })

  it('finds the main repository of a linked worktree, and nothing for a plain checkout', () => {
    expect(gitCommonDir('/home/u/wt/task', () => 'gitdir: /home/u/code/app/.git/worktrees/task\n')).toBe('/home/u/code/app/.git')
    expect(gitCommonDir('/home/u/wt/task', () => 'gitdir: /somewhere/else\n')).toBeUndefined()
    expect(gitCommonDir('/home/u/code/app', () => { throw new Error('EISDIR') })).toBeUndefined()
  })

  it('tells the agent the sandbox reads nothing outside and its placeholders are not the project’s', () => {
    const notice = commandNotice(editionCommandAccess(commands, false, true))
    expect(notice).toContain('reads nothing outside')
    expect(notice).toContain('.mcp.json')
  })
})
