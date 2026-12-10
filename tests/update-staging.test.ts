import { EventEmitter } from 'node:events'
import { describe, expect, it } from 'vitest'
import { waitForStaged } from '../src/main/update-staging'

describe('waitForStaged', () => {
  it('without Squirrel, is ready when electron-updater has the download', async () => {
    const updater = new EventEmitter()
    const { ready } = waitForStaged(updater, new EventEmitter(), false)
    updater.emit('update-downloaded')
    await expect(ready).resolves.toBeUndefined()
    expect(updater.listenerCount('error')).toBe(0)
  })

  it('through Squirrel, waits for Squirrel instead of the zip on disk', async () => {
    const updater = new EventEmitter()
    const native = new EventEmitter()
    const { ready } = waitForStaged(updater, native, true)
    let settled = false
    void ready.then(() => (settled = true))
    updater.emit('update-downloaded') // electron-updater says "downloaded" before Squirrel has checked the signature
    await Promise.resolve()
    expect(settled).toBe(false)
    native.emit('update-downloaded')
    await expect(ready).resolves.toBeUndefined()
    expect(native.listenerCount('update-downloaded')).toBe(0)
  })

  it('through Squirrel, an app that Squirrel refuses rejects, so no Restart button is offered', async () => {
    const updater = new EventEmitter()
    const { ready } = waitForStaged(updater, new EventEmitter(), true)
    updater.emit('update-downloaded')
    updater.emit('error', new Error('Code signature at URL did not pass validation'))
    await expect(ready).rejects.toThrow('did not pass validation')
    expect(updater.listenerCount('error')).toBe(0)
  })

  it('detach removes every listener it added', () => {
    const updater = new EventEmitter()
    const native = new EventEmitter()
    const { ready, detach } = waitForStaged(updater, native, true)
    ready.catch(() => undefined)
    detach()
    expect(updater.listenerCount('error') + native.listenerCount('update-downloaded') + updater.listenerCount('update-downloaded')).toBe(0)
  })
})
