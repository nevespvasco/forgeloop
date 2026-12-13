import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { chmod, mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { AppRunConfigSchema, DeviceStepConfigSchema, DeviceTargetSchema, ProjectSchema, StepSchema, WebRunConfigSchema, type WebRunConfig } from '../src/shared/domain'
import { appPlatformsOf, appRunIssues, appRunOf, describeAppRun, isLoopbackHttpUrl, splitCommandLine, webConfigIssues } from '../src/shared/domain-helpers'
import { AppRunManager } from '../src/core/app-run/manager'
import { checkAppRunStep } from '../src/core/app-run/check'
import { missingDependencies, notFoundHint } from '../src/core/app-run/dependencies'
import { suggestAppRun } from '../src/core/app-run/detect'
import { WebStartError, type WebHandle } from '../src/core/app-run/types'
import { requireLoopbackUrl, waitForReady } from '../src/core/app-run/web'
import { executeRun, type EngineEvent, type EngineHost } from '../src/core/engine/engine'
import { startProcess } from '../src/core/exec'
import { PNG_SIGNATURE } from '../src/core/devices/tools'
import { factory, host, run, scripted, step } from './engine-helpers'
import { tempDir } from './helpers'

const live = () => new AbortController().signal
const web = (extra: Partial<WebRunConfig> = {}): WebRunConfig => WebRunConfigSchema.parse({ command: 'npm run dev', url: 'http://localhost:5173', ...extra })
const PNG = Buffer.concat([PNG_SIGNATURE, Buffer.from('page')])

/** A program that listens on `port` like a dev server would, started through the same code path as a real one. */
const DEV_SERVER = `
const http = require('node:http')
const port = Number(process.argv[2])
const delay = Number(process.argv[3] || 0)
setTimeout(() => http.createServer((req, res) => res.end('ok')).listen(port, '127.0.0.1', () => console.log('ready on ' + port)), delay)
setInterval(() => {}, 1000)
`

const servers: Server[] = []
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => new Promise<void>((resolve) => s.close(() => resolve()))))
})

/** A free port: ask the OS, then give it back. */
async function freePort(): Promise<number> {
  const probe = createServer()
  await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve))
  const { port } = probe.address() as AddressInfo
  await new Promise<void>((resolve) => probe.close(() => resolve()))
  return port
}

async function devServerProject(port: number, delayMs = 0) {
  const dir = await tempDir('aif-appdev-')
  await writeFile(join(dir, 'server.cjs'), DEV_SERVER)
  return { dir, command: `${process.execPath} server.cjs ${port} ${delayMs}`, url: `http://127.0.0.1:${port}` }
}

describe('what the shared helpers say about the web part', () => {
  it('only accepts http(s) on this computer, with no user name or password', () => {
    for (const ok of ['http://localhost:3000', 'https://localhost', 'http://127.0.0.1:5173/x', 'http://[::1]:8080', 'http://app.localhost:3000']) expect(isLoopbackHttpUrl(ok), ok).toBe(true)
    for (const bad of ['http://example.com', 'ftp://localhost', 'http://user:pw@localhost', 'http://localhost.evil.com', 'http://10.0.0.5:3000', 'file:///etc/passwd', 'javascript:alert(1)', 'not a url', '']) expect(isLoopbackHttpUrl(bad), bad).toBe(false)
  })

  it('splits a command line into words, with quotes and no shell syntax', () => {
    expect(splitCommandLine('npm run dev -- --port 4000')).toEqual(['npm', 'run', 'dev', '--', '--port', '4000'])
    expect(splitCommandLine(`node -e "console.log('a b')"`)).toEqual(['node', '-e', "console.log('a b')"])
    expect(splitCommandLine('echo $HOME && rm -rf /')).toEqual(['echo', '$HOME', '&&', 'rm', '-rf', '/']) // plain words: nothing runs them
    expect(splitCommandLine('   ')).toBeNull()
    expect(splitCommandLine('npm "run dev')).toBeNull()
  })

  it('flags an empty command, an unclosed quote and an address outside this computer', () => {
    expect(webConfigIssues(web())).toEqual({})
    expect(webConfigIssues(web({ command: '' })).command).toMatch(/Enter the command/)
    expect(webConfigIssues(web({ command: 'npm "run' })).command).toMatch(/quote/)
    expect(webConfigIssues(web({ command: 'a\nb' })).command).toMatch(/one line/)
    expect(webConfigIssues(web({ url: 'https://example.com' })).url).toMatch(/this computer/)
    expect(webConfigIssues(web({ url: '' })).url).toMatch(/Enter the address/)
  })

  it('has a screen-sized default for every web setting, and caps what a file can hold', () => {
    expect(WebRunConfigSchema.parse({})).toEqual({ command: '', url: 'http://localhost:3000', readyTimeoutSec: 60, keep: 'until-stopped', open: true, screenshot: false })
    expect(WebRunConfigSchema.safeParse({ readyTimeoutSec: 2 }).success).toBe(false)
    expect(WebRunConfigSchema.safeParse({ command: 'x'.repeat(501) }).success).toBe(false)
    expect(WebRunConfigSchema.safeParse({ keep: 'forever' }).success).toBe(false)
  })
})

describe('a step runs on one or more platforms', () => {
  const android = DeviceStepConfigSchema.parse({ platform: 'android', target: DeviceTargetSchema.parse({ kind: 'android', avd: 'Pixel_8' }), screenshot: true })

  it('reads an older device step as the same thing with its one platform on', () => {
    const legacy = StepSchema.parse({ id: 'd', title: 'd', kind: 'device', prompt: '', system: '', gate: 'none', remember: false, disabled: false, device: android })
    expect(appPlatformsOf(appRunOf(legacy))).toEqual(['android'])
    expect(appRunOf(legacy)?.android).toEqual(android)
    const modern = StepSchema.parse({ id: 'd', title: 'd', kind: 'device', prompt: '', system: '', gate: 'none', remember: false, disabled: false, app: { ios: { screenshot: false } }, device: android })
    expect(appPlatformsOf(appRunOf(modern))).toEqual(['ios']) // `app` wins; the block's platform is fixed by its key
    expect(appRunOf(modern)?.ios?.platform).toBe('ios')
  })

  it('lists the platforms in running order whatever order they were written in', () => {
    const app = AppRunConfigSchema.parse({ ios: {}, android: {}, web: { command: 'npm start' } })
    expect(appPlatformsOf(app)).toEqual(['web', 'android', 'ios'])
  })

  it('heads each block only when there is more than one, and keeps a lone platform\'s text as it was', () => {
    const one = describeAppRun({ android })
    expect(one[0]).toMatch(/^Start Android emulator Pixel_8/)
    const many = describeAppRun({ web: web(), android })
    expect(many[0]).toBe('— Web')
    expect(many).toContain('— Android')
    expect(many).toContain('Start the dev server: npm run dev')
  })

  it('collects the problems of every platform under its own key, and says when nothing is on', () => {
    expect(Object.keys(appRunIssues({}))).toEqual(['app'])
    const issues = appRunIssues({ web: web({ command: '' }), android: { ...android, appId: 'bad id' } })
    expect(Object.keys(issues).sort()).toEqual(['android.appId', 'web.command'])
  })

  it('checks every platform before anything is asked, in the editor\'s words', () => {
    expect(checkAppRunStep('Go', undefined)).toMatch(/no settings/)
    expect(checkAppRunStep('Go', {})).toMatch(/Choose where "Go" runs the app/)
    expect(checkAppRunStep('Go', { web: web({ command: '' }) })).toMatch(/Web step "Go": Enter the command/)
    expect(checkAppRunStep('Go', { android: { platform: 'android', screenshot: false } })).toMatch(/Choose an emulator or simulator for "Go"/)
    expect(checkAppRunStep('Go', { web: web(), android })).toBeUndefined()
  })

  it('keeps the command in the project and out of anything that is exported', () => {
    const parsed = ProjectSchema.parse({ id: 'p', name: 'P', path: '/tmp/p', createdAt: 1, updatedAt: 1, runApp: { web: { command: 'npm run dev' } } })
    expect(parsed.runApp?.web?.command).toBe('npm run dev')
    expect(ProjectSchema.safeParse({ id: 'p', name: 'P', path: '/tmp/p', createdAt: 1, updatedAt: 1 }).success).toBe(true)
  })
})

describe('starting a long-running program', () => {
  it('keeps running after the call returns, collects what it prints and stops with its whole group', async () => {
    const dir = await tempDir('aif-proc-')
    const proc = await startProcess({ file: process.execPath, args: ['-e', "console.log('hello'); setInterval(() => {}, 1000)"] }, { cwd: dir })
    await new Promise((r) => setTimeout(r, 300))
    expect(proc.running).toBe(true)
    expect(proc.output()).toContain('hello')
    await proc.stop()
    expect(proc.running).toBe(false)
    expect((await proc.exited).code).toBeNull() // ended by a signal
  })

  it('does not hand the app\'s secrets to the program, and tells a dev server not to open a browser', async () => {
    const dir = await tempDir('aif-proc-env-')
    process.env.AIF_SECRET_TOKEN = 'hunter2'
    try {
      const proc = await startProcess({ file: process.execPath, args: ['-e', "console.log(JSON.stringify({ s: process.env.AIF_SECRET_TOKEN ?? null, b: process.env.BROWSER, ci: process.env.CI ?? null }))"] }, { cwd: dir })
      await proc.exited
      expect(JSON.parse(proc.output().trim())).toEqual({ s: null, b: 'none', ci: null })
    } finally {
      delete process.env.AIF_SECRET_TOKEN
    }
  })

  it('reports a program that cannot start instead of throwing later', async () => {
    const dir = await tempDir('aif-proc-missing-')
    const proc = await startProcess({ file: '/definitely/not/here', args: [] }, { cwd: dir })
    const result = await proc.exited
    expect(result.error).toMatch(/ENOENT/)
    expect(proc.running).toBe(false)
  })

  it('refuses a program that could be read as an option, and a folder that is not there', async () => {
    const dir = await tempDir('aif-proc-bad-')
    await expect(startProcess({ file: '-rf', args: [] }, { cwd: dir })).rejects.toThrow(/not valid/)
    await expect(startProcess({ file: 'x', args: ['a\0b'] }, { cwd: dir })).rejects.toThrow(/not valid/)
    await expect(startProcess({ file: process.execPath, args: [] }, { cwd: join(dir, 'nope') })).rejects.toThrow(/not found/)
  })
})

describe('waiting for a dev server', () => {
  it('refuses an address outside this computer before making any request', async () => {
    expect(() => requireLoopbackUrl('http://example.com')).toThrow(/on this computer/)
    await expect(waitForReady('http://example.com', { timeoutMs: 50, signal: live() })).rejects.toThrow(/on this computer/)
  })

  it('counts any answer, even an error page, and gives up with a message that names the address', async () => {
    const server = createServer((_req, res) => ((res.statusCode = 500), res.end('boom')))
    servers.push(server)
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const port = (server.address() as AddressInfo).port
    await expect(waitForReady(`http://127.0.0.1:${port}`, { timeoutMs: 2000, signal: live(), intervalMs: 20 })).resolves.toBeUndefined()
    const closed = await freePort()
    await expect(waitForReady(`http://127.0.0.1:${closed}`, { timeoutMs: 150, signal: live(), intervalMs: 20 })).rejects.toThrow(new RegExp(`Nothing answered at http://127.0.0.1:${closed}`))
  })

  it('stops at once when the program exits before it answers, and shows what it printed', async () => {
    const dir = await tempDir('aif-ready-exit-')
    const proc = await startProcess({ file: process.execPath, args: ['-e', "console.error('port in use'); process.exit(3)"] }, { cwd: dir })
    const port = await freePort()
    await expect(waitForReady(`http://127.0.0.1:${port}`, { timeoutMs: 5000, signal: live(), process: proc, intervalMs: 20 })).rejects.toThrow(/stopped before it answered \(exit code 3\)\.\nport in use/)
  })

  it('ends when it is cancelled', async () => {
    const controller = new AbortController()
    const port = await freePort()
    const waiting = waitForReady(`http://127.0.0.1:${port}`, { timeoutMs: 5000, signal: controller.signal, intervalMs: 20 })
    setTimeout(() => controller.abort(), 60)
    await expect(waiting).rejects.toThrow(/Cancelled/)
  })
})

describe('the apps a project has running', () => {
  const managers: AppRunManager[] = []
  const make = (options: ConstructorParameters<typeof AppRunManager>[0] = {}) => {
    const published: string[] = []
    const manager = new AppRunManager({ readyIntervalMs: 20, publish: (s) => published.push(`${s.platform}:${s.state}`), ...options })
    managers.push(manager)
    return { manager, published }
  }
  afterEach(async () => {
    await Promise.all(managers.splice(0).map((m) => m.stopAll()))
  })

  it('starts the server, waits until it answers, and reports every state on the way', async () => {
    const { dir, command, url } = await devServerProject(await freePort(), 150)
    const { manager, published } = make()
    const handle = await manager.startWeb({ projectId: 'p1', cwd: dir, config: web({ command, url }), owner: { kind: 'user' }, signal: live() })
    expect(handle).toMatchObject({ url: `${url}/`, reused: false, keep: 'until-stopped' })
    expect(handle.readyMs).toBeGreaterThan(50)
    expect(published).toEqual(['web:starting', 'web:ready'])
    expect(manager.runningUrl('p1')).toBe(`${url}/`)
    expect(manager.output('p1')).toContain('ready on')
    await manager.stop('p1')
    expect(published.at(-1)).toBe('web:stopped')
    expect(manager.runningUrl('p1')).toBeUndefined()
    expect(manager.output('p1')).toContain('ready on') // the last output is kept after the stop
  })

  it('reuses the same server instead of starting a second, and lets it outlive a run when asked', async () => {
    const { dir, command, url } = await devServerProject(await freePort())
    const { manager, published } = make()
    const first = await manager.startWeb({ projectId: 'p1', cwd: dir, config: web({ command, url, keep: 'run' }), owner: { kind: 'run', runId: 'r1' }, signal: live() })
    const second = await manager.startWeb({ projectId: 'p1', cwd: dir, config: web({ command, url, keep: 'until-stopped' }), owner: { kind: 'run', runId: 'r2' }, signal: live() })
    expect(first.reused).toBe(false)
    expect(second).toMatchObject({ reused: true, keep: 'until-stopped' })
    expect(published.filter((s) => s === 'web:starting')).toHaveLength(1)
    await manager.releaseRun('r1')
    await manager.releaseRun('r2')
    expect(manager.runningUrl('p1')).toBe(`${url}/`) // the user keeps it until they stop it
  })

  it('stops a run\'s own servers when the run ends, and a step\'s when the step ends', async () => {
    const run1 = await devServerProject(await freePort())
    const step1 = await devServerProject(await freePort())
    const { manager } = make()
    const forRun = await manager.startWeb({ projectId: 'a', cwd: run1.dir, config: web({ command: run1.command, url: run1.url, keep: 'run' }), owner: { kind: 'run', runId: 'r1' }, signal: live() })
    const forStep = await manager.startWeb({ projectId: 'b', cwd: step1.dir, config: web({ command: step1.command, url: step1.url, keep: 'step' }), owner: { kind: 'run', runId: 'r1' }, signal: live() })
    await forRun.release() // keep: run is not the step's to end
    expect(manager.runningUrl('a')).toBeDefined()
    await forStep.release()
    expect(manager.runningUrl('b')).toBeUndefined()
    await manager.releaseRun('r1')
    expect(manager.runningUrl('a')).toBeUndefined()
  })

  it('does not take over a server the user started themselves, and never stops it', async () => {
    const own = createServer((_req, res) => res.end('mine'))
    servers.push(own)
    await new Promise<void>((resolve) => own.listen(0, '127.0.0.1', resolve))
    const port = (own.address() as AddressInfo).port
    const dir = await tempDir('aif-own-')
    const { manager, published } = make()
    const handle = await manager.startWeb({ projectId: 'p1', cwd: dir, config: web({ command: `${process.execPath} -e "process.exit(9)"`, url: `http://127.0.0.1:${port}` }), owner: { kind: 'user' }, signal: live() })
    expect(handle.reused).toBe(true)
    expect(published).toEqual([]) // nothing of ours is running
    await manager.stop('p1')
    expect((await fetch(`http://127.0.0.1:${port}`)).status).toBe(200)
  })

  describe('when the check must see this task\'s own code (refuseReuse, ADR-0118)', () => {
    it('fails with "port in use" when the user\'s own server answers, and leaves it running', async () => {
      const own = createServer((_req, res) => res.end('mine'))
      servers.push(own)
      await new Promise<void>((resolve) => own.listen(0, '127.0.0.1', resolve))
      const port = (own.address() as AddressInfo).port
      const dir = await tempDir('aif-refuse-')
      const { manager, published } = make()
      const config = web({ command: `${process.execPath} -e "process.exit(9)"`, url: `http://127.0.0.1:${port}`, keep: 'run', refuseReuse: true })
      const error = await manager.startWeb({ projectId: 'p1', cwd: dir, config, owner: { kind: 'run', runId: 'r1' }, signal: live() }).catch((e: unknown) => e)
      expect(error).toBeInstanceOf(WebStartError)
      expect((error as WebStartError).message).toMatch(/^Port in use/)
      expect(published).toEqual([]) // nothing was started, nothing is ours to stop
      await manager.releaseRun('r1')
      expect((await fetch(`http://127.0.0.1:${port}`)).status).toBe(200)
      // The same address without the option is reused, as it always was.
      expect((await manager.startWeb({ projectId: 'p1', cwd: dir, config: { ...config, refuseReuse: undefined }, owner: { kind: 'run', runId: 'r1' }, signal: live() })).reused).toBe(true)
    })

    it('does not use, replace or stop the server of another run, but takes its own from an earlier step', async () => {
      const { dir, command, url } = await devServerProject(await freePort())
      const { manager } = make()
      const config = web({ command, url, keep: 'run', refuseReuse: true })
      const first = await manager.startWeb({ projectId: 'p1', cwd: dir, config, owner: { kind: 'run', runId: 'r1' }, signal: live() })
      expect(first.reused).toBe(false)
      const again = await manager.startWeb({ projectId: 'p1', cwd: dir, config, owner: { kind: 'run', runId: 'r1' }, signal: live() })
      expect(again.reused).toBe(true) // the next round of the same run
      const other = await tempDir('aif-refuse-other-')
      await expect(manager.startWeb({ projectId: 'p1', cwd: other, config, owner: { kind: 'run', runId: 'r2' }, signal: live() })).rejects.toThrow(/^Port in use/)
      await expect(manager.startWeb({ projectId: 'p1', cwd: dir, config, owner: { kind: 'run', runId: 'r2' }, signal: live() })).rejects.toThrow(/^Port in use/)
      expect(manager.runningUrl('p1')).toBe(`${url}/`) // r1's server is still up
      await manager.releaseRun('r1')
      expect(manager.runningUrl('p1')).toBeUndefined()
    })
  })

  it('fails with the program\'s own words, and leaves nothing running', async () => {
    const dir = await tempDir('aif-fail-')
    const port = await freePort()
    const { manager, published } = make()
    const error = await manager
      .startWeb({ projectId: 'p1', cwd: dir, config: web({ command: `${process.execPath} -e "console.error('EADDRINUSE'); process.exit(1)"`, url: `http://127.0.0.1:${port}` }), owner: { kind: 'user' }, signal: live() })
      .catch((e: unknown) => e)
    expect(error).toBeInstanceOf(WebStartError)
    expect((error as WebStartError).phase).toBe('wait-ready')
    expect((error as Error).message).toMatch(/EADDRINUSE/)
    expect(published.at(-1)).toBe('web:failed')
    expect(manager.runningUrl('p1')).toBeUndefined()
    const missing = await manager.startWeb({ projectId: 'p2', cwd: dir, config: web({ command: '/definitely/not/here', url: `http://127.0.0.1:${port}` }), owner: { kind: 'user' }, signal: live() }).catch((e: unknown) => e)
    expect((missing as Error).message).toMatch(/ENOENT/)
  })

  it('says the packages are not installed instead of starting, naming the project\'s package manager', async () => {
    const dir = await tempDir('aif-nodeps-')
    const port = await freePort()
    await writeFile(join(dir, 'package.json'), JSON.stringify({ scripts: { dev: 'tsx watch main.ts' }, devDependencies: { tsx: '^4.0.0' } }))
    await writeFile(join(dir, 'pnpm-lock.yaml'), 'lockfileVersion: 9\n')
    const { manager, published } = make()
    const error = await manager.startWeb({ projectId: 'p1', cwd: dir, config: web({ command: 'pnpm run dev', url: `http://127.0.0.1:${port}` }), owner: { kind: 'user' }, signal: live() }).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(WebStartError)
    expect((error as WebStartError).phase).toBe('start-server')
    expect((error as Error).message).toMatch(/not installed.*pnpm install/)
    expect(published.at(-1)).toBe('web:failed')
    expect(manager.status().find((s) => s.projectId === 'p1')?.detail).toMatch(/pnpm install/)
  })

  it('does not ask for an install when there is one, nothing to install, or the command is not a package manager', async () => {
    const withModules = await tempDir('aif-deps-')
    await writeFile(join(withModules, 'package.json'), JSON.stringify({ dependencies: { a: '1' } }))
    await mkdir(join(withModules, 'node_modules'))
    const pnp = await tempDir('aif-pnp-')
    await writeFile(join(pnp, 'package.json'), JSON.stringify({ dependencies: { a: '1' } }))
    await writeFile(join(pnp, '.pnp.cjs'), '')
    const empty = await tempDir('aif-empty-')
    await writeFile(join(empty, 'package.json'), JSON.stringify({ scripts: { dev: 'node x' } }))
    const bare = await tempDir('aif-bare-')
    await writeFile(join(bare, 'package.json'), JSON.stringify({ dependencies: { a: '1' } }))
    expect(await missingDependencies(withModules, 'npm')).toBeUndefined()
    expect(await missingDependencies(pnp, 'yarn')).toBeUndefined()
    expect(await missingDependencies(empty, 'npm')).toBeUndefined()
    expect(await missingDependencies(bare, process.execPath)).toBeUndefined()
    expect(await missingDependencies(bare, '/usr/local/bin/npm')).toMatch(/npm install/)
  })

  it('adds an install hint when the server dies because the shell could not find a program', async () => {
    const dir = await tempDir('aif-127-')
    const port = await freePort()
    const { manager } = make()
    const error = await manager
      .startWeb({ projectId: 'p1', cwd: dir, config: web({ command: `${process.execPath} -e "console.error('sh: 1: tsx: not found'); process.exit(127)"`, url: `http://127.0.0.1:${port}` }), owner: { kind: 'user' }, signal: live() })
      .catch((e: unknown) => e)
    expect((error as Error).message).toMatch(/was not found.*npm install/)
    expect((error as Error).message).toMatch(/tsx: not found/)
    expect(await notFoundHint(dir, 1, 'tsx: not found')).toBeUndefined()
  })

  it('refuses an address outside this computer and a command it cannot read', async () => {
    const dir = await tempDir('aif-refuse-')
    const { manager } = make()
    await expect(manager.startWeb({ projectId: 'p', cwd: dir, config: web({ url: 'https://example.com' }), owner: { kind: 'user' }, signal: live() })).rejects.toThrow(/this computer/)
    await expect(manager.startWeb({ projectId: 'p', cwd: dir, config: web({ command: 'npm "run' }), owner: { kind: 'user' }, signal: live() })).rejects.toThrow(/quote/)
  })

  it('stops a server that is still starting when the user cancels', async () => {
    const { dir, command, url } = await devServerProject(await freePort(), 3000)
    const { manager, published } = make()
    const controller = new AbortController()
    const starting = manager.startWeb({ projectId: 'p1', cwd: dir, config: web({ command, url, readyTimeoutSec: 30 }), owner: { kind: 'user' }, signal: controller.signal })
    setTimeout(() => controller.abort(), 200)
    await expect(starting).rejects.toThrow(/Cancelled/)
    expect(published.at(-1)).toBe('web:stopped')
    expect(manager.runningUrl('p1')).toBeUndefined()
  })

  it('says when a server it started goes away on its own', async () => {
    const dir = await tempDir('aif-crash-')
    const port = await freePort()
    await writeFile(join(dir, 'server.cjs'), `const http = require('node:http'); http.createServer((q, r) => r.end('ok')).listen(${port}, '127.0.0.1', () => setTimeout(() => process.exit(2), 150))`)
    const { manager, published } = make()
    await manager.startWeb({ projectId: 'p1', cwd: dir, config: web({ command: `${process.execPath} server.cjs`, url: `http://127.0.0.1:${port}` }), owner: { kind: 'user' }, signal: live() })
    await new Promise((r) => setTimeout(r, 500))
    expect(published.at(-1)).toBe('web:failed')
    expect(manager.status().find((s) => s.platform === 'web')?.detail).toMatch(/exit code 2/)
  })

  it('runs a project\'s saved settings on demand and stops them all', async () => {
    const { dir, command, url } = await devServerProject(await freePort())
    const { manager } = make()
    const statuses = await manager.start('p1', dir, { web: web({ command, url, keep: 'step' }) })
    expect(statuses).toEqual([expect.objectContaining({ platform: 'web', state: 'ready', startedBy: 'user' })])
    expect(manager.runningUrl('p1')).toBeDefined() // on demand it stays up, whatever the step setting said
    await manager.stopAll()
    expect(manager.status().find((s) => s.platform === 'web')?.state).toBe('stopped')
  })

  it('reports a platform that failed without stopping the others', async () => {
    const { dir, command, url } = await devServerProject(await freePort())
    const { manager } = make() // no device provider
    const statuses = await manager.start('p1', dir, { web: web({ command, url }), android: DeviceStepConfigSchema.parse({ platform: 'android', target: { kind: 'android', avd: 'Pixel_8' } }) })
    expect(statuses.map((s) => `${s.platform}:${s.state}`).sort()).toEqual(['android:failed', 'web:ready'])
    expect(statuses.find((s) => s.platform === 'android')?.detail).toMatch(/cannot run emulators/)
  })

  it('refuses to start settings that are not complete', async () => {
    const { manager } = make()
    await expect(manager.start('p1', '/tmp', {})).rejects.toThrow(/Choose where/)
    await expect(manager.start('p1', '/tmp', { web: web({ command: '' }) })).rejects.toThrow(/Enter the command/)
  })
})

describe('suggesting how to run a project', () => {
  it('reads a dev script, the package manager and the tool\'s usual port', async () => {
    const dir = await tempDir('aif-suggest-')
    await writeFile(join(dir, 'package.json'), JSON.stringify({ scripts: { dev: 'vite', build: 'vite build' }, devDependencies: { vite: '^5' } }))
    await writeFile(join(dir, 'pnpm-lock.yaml'), '')
    expect(await suggestAppRun(dir)).toEqual({ web: { command: 'pnpm run dev', url: 'http://localhost:5173', readyTimeoutSec: 60, keep: 'until-stopped', open: true, screenshot: false } })
  })

  it('falls back to start and to port 3000, and ignores script names it would not turn into a command', async () => {
    const dir = await tempDir('aif-suggest-start-')
    await writeFile(join(dir, 'package.json'), JSON.stringify({ scripts: { start: 'node .', 'dev; rm -rf /': 'x' } }))
    expect((await suggestAppRun(dir)).web).toMatchObject({ command: 'npm start', url: 'http://localhost:3000' })
    const evil = await tempDir('aif-suggest-evil-')
    await writeFile(join(evil, 'package.json'), JSON.stringify({ scripts: { 'dev; rm -rf /': 'x' } }))
    expect(await suggestAppRun(evil)).toEqual({})
  })

  it('finds a Gradle wrapper and an Xcode project, and nothing in a plain folder', async () => {
    const dir = await tempDir('aif-suggest-mobile-')
    await writeFile(join(dir, 'gradlew'), '#!/bin/sh\n')
    await chmod(join(dir, 'gradlew'), 0o755)
    await writeFile(join(dir, 'package.json'), '{ not json')
    const { mkdir } = await import('node:fs/promises')
    await mkdir(join(dir, 'My.xcodeproj'))
    expect(await suggestAppRun(dir)).toEqual({ android: { platform: 'android', screenshot: false }, ios: { platform: 'ios', screenshot: false } })
    expect(await suggestAppRun(await tempDir('aif-suggest-empty-'))).toEqual({})
  })
})

describe('"Run the app" steps in a run', () => {
  const fakeHandle = (overrides: Partial<WebHandle> = {}): WebHandle & { released: number } => {
    const handle = { url: 'http://localhost:5173/', reused: false, startMs: 400, readyMs: 2100, keep: 'until-stopped' as const, released: 0, release: async () => void (handle.released += 1), ...overrides }
    return handle
  }

  function setup(options: { start?: EngineHost['web'] extends infer W ? (W extends { start: infer S } ? S : never) : never; open?: boolean; capture?: 'png' | 'none' | 'throw'; approve?: 'approve' | 'reject' } = {}) {
    const calls: string[] = []
    const opened: string[] = []
    const shots: string[] = []
    const { h, events } = host(scripted(() => 'x'), {
      requestApproval: async () => (calls.push('approval'), { action: options.approve ?? 'approve' }),
      web: {
        start: options.start ?? (async (input) => (calls.push(`start ${input.config.command} keep=${input.config.keep}`), fakeHandle({ keep: input.config.keep }))),
        ...(options.open === false ? {} : { open: async (url: string) => void (calls.push('open'), opened.push(url)) }),
        capture: async () => {
          if (options.capture === 'throw') throw new Error('the page did not load in time')
          return options.capture === 'none' ? undefined : PNG
        }
      },
      screenshots: { save: async (_run, name) => void shots.push(name) }
    })
    return { h, events, calls, opened, shots }
  }

  const appStep = (app: Record<string, unknown>, extra: Record<string, unknown> = {}) => step({ id: 'app', prompt: '', kind: 'device', app: AppRunConfigSchema.parse(app), ...extra } as never)
  const project = async () => ({ context: { projectPath: await tempDir('aif-apprun-'), include: [], exclude: [], maxBytes: 60_000, includeTree: true } })
  const go = (f: ReturnType<typeof factory>, h: EngineHost, trigger?: 'schedule') => {
    const r = run(f)
    if (trigger) r.trigger = trigger
    return executeRun({ run: r, host: h, signal: live(), retryDelayMs: 1 }).then(() => r)
  }

  it('asks first, starts the server, opens it and keeps a screenshot of the page', async () => {
    const { h, events, calls, opened, shots } = setup()
    const r = await go(factory([appStep({ web: { command: 'npm run dev', url: 'http://localhost:5173', screenshot: true } })], await project()), h)
    expect(r.status).toBe('succeeded')
    expect(calls).toEqual(['approval', 'start npm run dev keep=until-stopped', 'open'])
    expect(opened).toEqual(['http://localhost:5173/'])
    const done = r.stepRuns[0]
    expect(done?.deviceActions?.map((a) => `${a.action}:${a.ok}`)).toEqual(['start-server:true', 'wait-ready:true', 'open-browser:true', 'screenshot:true'])
    expect(done?.deviceActions?.every((a) => a.platform === undefined)).toBe(true) // one platform: nothing to tell apart
    expect(done?.web).toEqual({ url: 'http://localhost:5173/', reused: false, keep: 'until-stopped', readyMs: 2100 })
    expect(done?.screenshots).toEqual([{ name: 'app-1.png', bytes: PNG.length }])
    expect(shots).toEqual(['app-1.png'])
    expect(done?.output).toContain('web: http://localhost:5173/ (started in 2.5s, stays up until you stop it)')
    expect(done?.prompt).toContain('Start the dev server: npm run dev')
    expect(events.filter((e) => e.type === 'web.ready')).toHaveLength(1)
    expect(events.filter((e) => e.type === 'device.action')).toHaveLength(4)
  })

  it('starts nothing when the approval is rejected, and a half-filled step never asks', async () => {
    const rejected = setup({ approve: 'reject' })
    const r = await go(factory([appStep({ web: { command: 'npm run dev' } })], await project()), rejected.h)
    expect(r.status).toBe('cancelled')
    expect(rejected.calls).toEqual(['approval'])

    const empty = setup()
    const failed = await go(factory([appStep({ web: { command: '' } })], await project()), empty.h)
    expect(failed.status).toBe('failed')
    expect(failed.error).toMatch(/Web step "app": Enter the command/)
    expect(empty.calls).toEqual([]) // failed before the approval was asked
  })

  it('needs a project folder and a build that can start a web app', async () => {
    const noFolder = setup()
    const a = await go(factory([appStep({ web: { command: 'npm run dev' } })], { context: { include: [], exclude: [], maxBytes: 60_000, includeTree: true } }), noFolder.h)
    expect(a.error).toMatch(/needs a project folder|from the project folder/)
    const { h } = host(scripted(() => 'x'))
    const b = await go(factory([appStep({ web: { command: 'npm run dev' } })], await project()), h)
    expect(b.error).toMatch(/cannot start a web app/)
  })

  it('fails with the server\'s own reason, in the action it failed in, and still runs the other platforms', async () => {
    const { h } = setup({ start: async () => Promise.reject(new WebStartError('Nothing answered at http://localhost:5173/ within 60 seconds.\nEADDRINUSE', 'wait-ready', 'timeout')) })
    const r = await go(factory([appStep({ web: { command: 'npm run dev' } })], { ...(await project()), trustCommands: true }), h)
    expect(r.status).toBe('failed')
    expect(r.error).toBe('Web: Nothing answered at http://localhost:5173/ within 60 seconds.')
    const action = r.stepRuns[0]?.deviceActions?.[0]
    expect(action).toMatchObject({ action: 'wait-ready', ok: false })
    expect(r.stepRuns[0]?.output).toContain('✗ Wait for the server')
    expect(r.stepRuns[0]?.output).toContain('    EADDRINUSE')
  })

  it('lets go of what a step started once it is done, whatever happened', async () => {
    const handle = fakeHandle({ keep: 'step' })
    const { h } = setup({ start: async () => handle, capture: 'throw' })
    const r = await go(factory([appStep({ web: { command: 'npm run dev', keep: 'step', screenshot: true } })], { ...(await project()), trustCommands: true }), h)
    expect(r.status).toBe('failed')
    expect(r.error).toMatch(/screenshot failed: the page did not load in time/)
    expect(handle.released).toBe(1)
  })

  it('does not open a browser or keep a server nobody can stop when a scheduled run starts it', async () => {
    const { h, calls, opened } = setup()
    const r = await go(factory([appStep({ web: { command: 'npm run dev' } })], { ...(await project()), trustCommands: true }), h, 'schedule')
    expect(r.status).toBe('succeeded')
    expect(calls).toEqual(['start npm run dev keep=run'])
    expect(opened).toEqual([])
    expect(r.stepRuns[0]?.deviceActions?.find((a) => a.action === 'open-browser')?.detail).toMatch(/nobody is watching/)
  })

  it('keeps going when the browser cannot be opened: the app is up all the same', async () => {
    const { h } = setup({ open: false })
    const r = await go(factory([appStep({ web: { command: 'npm run dev' } })], { ...(await project()), trustCommands: true }), h)
    expect(r.status).toBe('succeeded')
    expect(r.stepRuns[0]?.deviceActions?.find((a) => a.action === 'open-browser')).toMatchObject({ ok: true })
  })

  it('reports a screenshot a build cannot take', async () => {
    const { h } = setup({ capture: 'none' })
    const r = await go(factory([appStep({ web: { command: 'npm run dev', screenshot: true } })], { ...(await project()), trustCommands: true }), h)
    expect(r.status).toBe('failed')
    expect(r.error).toMatch(/screenshot failed: This build cannot take a screenshot of a page/)
  })

  it('runs web first and a failing platform does not skip the next one', async () => {
    const acquired: string[] = []
    const { h, events } = host(scripted(() => 'x'), {
      web: { start: async () => Promise.reject(new WebStartError('no server', 'start-server')) },
      devices: {
        acquire: async (target) => {
          acquired.push(target.kind)
          return {
            device: { kind: target.kind, id: `${target.kind}:fake`, label: `Fake ${target.kind}`, bootedByForgeloop: true, reused: false, bootMs: 1000 },
            env: {},
            pathDirs: [],
            actions: { uninstall: async () => ({ ok: true }), install: async () => ({ ok: true }), clearData: async () => ({ ok: true }), launch: async () => ({ ok: true }), openUrl: async () => ({ ok: true }), screenshot: async () => ({ ok: true, png: PNG }) },
            release: async () => undefined
          }
        }
      },
      screenshots: { save: async () => undefined }
    })
    const android = { platform: 'android', target: { kind: 'android', avd: 'Pixel_8' }, appId: 'com.example.app', launch: {} }
    const ios = { platform: 'ios', target: { kind: 'ios', device: 'iPhone 16' }, screenshot: true }
    const r = await go(factory([appStep({ web: { command: 'npm run dev' }, ios, android })], { ...(await project()), trustCommands: true }), h)
    expect(acquired).toEqual(['android', 'ios']) // both ran, in this order, after the web part failed
    expect(r.status).toBe('failed')
    expect(r.error).toBe('Web: no server')
    const done = r.stepRuns[0]
    expect(done?.deviceActions?.map((a) => `${a.platform}:${a.action}:${a.ok}`)).toEqual(['web:start-server:false', 'android:launch:true', 'ios:screenshot:true'])
    expect(done?.devices?.map((d) => d.id)).toEqual(['android:fake', 'ios:fake'])
    expect(done?.device?.id).toBe('android:fake')
    expect(done?.output).toMatch(/── Web ──[\s\S]*── Android ──[\s\S]*── iOS ──/)
    expect(done?.prompt).toMatch(/^— Web\n/)
    expect(events.filter((e: EngineEvent) => e.type === 'device.ready')).toHaveLength(2)
  })
})
