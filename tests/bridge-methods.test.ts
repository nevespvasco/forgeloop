import { describe, expect, it, vi } from 'vitest'
import type { FactoryApi } from '../src/shared/api'
import { BRIDGE_METHODS, buildBridge, isBridgeMethod, type BridgeMethodsMatchApi } from '../src/shared/bridge-methods'
import { harness } from './service-harness'

// Compile-time: the table names exactly the request/response methods of `FactoryApi`. A method added to the contract
// without a row here (or the other way round) turns this line into an error.
const _exact: BridgeMethodsMatchApi = true
void _exact

describe('BRIDGE_METHODS', () => {
  it('lists exactly the methods the real services answer', async () => {
    const { api } = await harness()
    const answered = Object.entries(api as unknown as Record<string, unknown>)
      .filter(([, group]) => typeof group === 'object' && group !== null)
      .flatMap(([ns, group]) => Object.entries(group as Record<string, unknown>).filter(([, fn]) => typeof fn === 'function').map(([name]) => `${ns}.${name}`))
    const listed = Object.entries(BRIDGE_METHODS).flatMap(([ns, names]) => names.map((name) => `${ns}.${name}`))
    expect(listed.sort()).toEqual(answered.sort())
  })

  it('has no method twice', () => {
    for (const names of Object.values(BRIDGE_METHODS)) expect(new Set(names).size).toBe(names.length)
  })
})

describe('isBridgeMethod', () => {
  it('accepts a listed method and nothing else', () => {
    expect(isBridgeMethod('app.info')).toBe(true)
    expect(isBridgeMethod('runs.resolveApproval')).toBe(true)
    for (const bad of ['app.nope', 'nope.info', 'app', 'app.', '.info', 'constructor.constructor', '__proto__.x', 'app.__proto__', 'app.info.extra', 'toString.call', '']) expect(isBridgeMethod(bad)).toBe(false)
  })
})

describe('buildBridge', () => {
  it('turns every row into a function that sends its name and arguments', async () => {
    const call = vi.fn(async (method: string, ...args: unknown[]) => ({ method, args }))
    const bridge = buildBridge(call) as unknown as Record<string, Record<string, (...a: unknown[]) => Promise<unknown>>>
    expect(await bridge.runs?.resolveApproval?.('r1', 'a/b', { action: 'approve' })).toEqual({ method: 'runs.resolveApproval', args: ['r1', 'a/b', { action: 'approve' }] })
    expect(await bridge.app?.info?.()).toEqual({ method: 'app.info', args: [] })
    expect(Object.keys(bridge).sort()).toEqual(Object.keys(BRIDGE_METHODS).sort())
  })

  it('has the shape of FactoryApi without its push channels', () => {
    const bridge: Omit<FactoryApi, 'onRunEvent' | 'onMenuCommand' | 'onUpdateStatus' | 'onAppRunStatus' | 'setUnsaved'> = buildBridge(async () => undefined)
    expect(bridge.factories.list).toBeTypeOf('function')
  })
})
