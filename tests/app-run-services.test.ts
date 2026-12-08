import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { AppRunStatus, Project } from '../src/shared/domain'
import { harness } from './service-harness'
import { tempDir, testProject } from './helpers'

const DEV_SERVER = `const http = require('node:http'); http.createServer((q, r) => r.end('ok')).listen(Number(process.argv[2]), '127.0.0.1', () => console.log('listening')); setInterval(() => {}, 1000)`

async function freePort(): Promise<number> {
  const probe = createServer()
  await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve))
  const { port } = probe.address() as AddressInfo
  await new Promise<void>((resolve) => probe.close(() => resolve()))
  return port
}

/** A project whose folder holds a tiny dev server, with its Run app settings saved. */
async function withApp(h: Awaited<ReturnType<typeof harness>>) {
  const dir = await tempDir('aif-appsvc-')
  await writeFile(join(dir, 'server.cjs'), DEV_SERVER)
  const port = await freePort()
  const id = await testProject(h.api, dir)
  const project = (await h.api.projects.get(id)) as Project
  const saved = await h.api.projects.save({ ...project, runApp: { web: { command: `${process.execPath} server.cjs ${port}`, url: `http://127.0.0.1:${port}`, readyTimeoutSec: 20, keep: 'until-stopped', open: true, screenshot: false } } })
  return { id, project: saved, port, dir }
}

describe('Run app: the project\'s app at any time', () => {
  it('has nothing to start until the project says where, and starts what it says', async () => {
    const h = await harness()
    const pushed: AppRunStatus[] = []
    h.host.publishAppRunStatus = (status) => void pushed.push(status)
    const id = await testProject(h.api)
    await expect(h.api.appRun.start(id)).rejects.toThrow(/Choose where to run the app/)
    expect(await h.api.appRun.status()).toEqual([])

    const { id: appId, port } = await withApp(h)
    const statuses = await h.api.appRun.start(appId)
    expect(statuses).toEqual([expect.objectContaining({ projectId: appId, platform: 'web', state: 'ready', url: `http://127.0.0.1:${port}/`, startedBy: 'user' })])
    expect(pushed.map((s) => s.state)).toEqual(['starting', 'ready'])
    expect((await fetch(`http://127.0.0.1:${port}`)).status).toBe(200)
    expect(await h.api.appRun.output(appId)).toContain('listening')

    await h.api.appRun.stop(appId)
    expect((await h.api.appRun.status()).find((s) => s.projectId === appId)?.state).toBe('stopped')
    await expect(fetch(`http://127.0.0.1:${port}`)).rejects.toThrow()
    h.api.shutdown()
  })

  it('opens the address of the running server, never one it is given', async () => {
    const h = await harness()
    const opened: string[] = []
    h.host.openExternal = async (url) => void opened.push(url)
    const { id, port } = await withApp(h)
    await expect(h.api.appRun.open(id)).rejects.toThrow(/not running/)
    await h.api.appRun.start(id)
    await h.api.appRun.open(id)
    expect(opened).toEqual([`http://127.0.0.1:${port}/`])
    // Whatever a caller adds is ignored: the method takes a project id and nothing else.
    await (h.api.appRun.open as (id: string, url: string) => Promise<void>)(id, 'https://evil.example')
    expect(opened.at(-1)).toBe(`http://127.0.0.1:${port}/`)
    await h.api.appRun.stop(id)
    await expect(h.api.appRun.open(id)).rejects.toThrow(/not running/)
    h.api.shutdown()
  })

  it('says so when this build cannot open a browser', async () => {
    const h = await harness()
    const { id } = await withApp(h)
    await h.api.appRun.start(id)
    await expect(h.api.appRun.open(id)).rejects.toThrow(/cannot open the browser/)
    h.api.shutdown()
  })

  it('does not run an archived project, and stops what runs when a project is archived or deleted', async () => {
    const h = await harness()
    const { id, port } = await withApp(h)
    await h.api.appRun.start(id)
    await h.api.projects.archive(id, true)
    await expect(fetch(`http://127.0.0.1:${port}`)).rejects.toThrow()
    await expect(h.api.appRun.start(id)).rejects.toThrow(/archived/)
    await h.api.projects.archive(id, false)
    await h.api.appRun.start(id)
    expect((await fetch(`http://127.0.0.1:${port}`)).status).toBe(200)
    await h.api.projects.delete(id)
    await expect(fetch(`http://127.0.0.1:${port}`)).rejects.toThrow()
    expect((await h.api.appRun.status()).filter((s) => s.projectId === id)).toEqual([])
    h.api.shutdown()
  })

  it('ends every dev server when the app shuts down or starts over', async () => {
    const h = await harness()
    const { id, port } = await withApp(h)
    await h.api.appRun.start(id)
    h.api.shutdown()
    await new Promise((r) => setTimeout(r, 500))
    await expect(fetch(`http://127.0.0.1:${port}`)).rejects.toThrow()

    const again = await harness()
    const second = await withApp(again)
    await again.api.appRun.start(second.id)
    again.host.restart = () => undefined
    await again.api.app.resetAll()
    await expect(fetch(`http://127.0.0.1:${second.port}`)).rejects.toThrow()
  })

  it('suggests settings from the project\'s files and saves nothing', async () => {
    const h = await harness()
    const dir = await tempDir('aif-appsvc-suggest-')
    await writeFile(join(dir, 'package.json'), JSON.stringify({ scripts: { dev: 'vite' }, devDependencies: { vite: '5' } }))
    const id = await testProject(h.api, dir)
    expect((await h.api.appRun.suggest(id)).web?.url).toBe('http://localhost:5173')
    expect(((await h.api.projects.get(id)) as Project).runApp).toBeUndefined()
    await expect(h.api.appRun.suggest('missing')).rejects.toThrow()
    h.api.shutdown()
  })
})
