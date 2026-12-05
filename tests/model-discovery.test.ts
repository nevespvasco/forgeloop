import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ProviderConfigSchema, SettingsSchema, type ProviderConfig } from '../src/shared/domain'
import { MAX_LISTED_MODELS, sanitizeModelIds } from '../src/core/providers/model-list'
import { ProviderRegistry } from '../src/core/providers/registry'
import type { SecretStore } from '../src/core/store/secrets'
import { ProviderStore, SettingsStore } from '../src/core/store/stores'
import { mergeModels, modelListKey } from '../src/renderer/src/lib/providerModels'
import { tempDir } from './helpers'

const servers: Server[] = []
afterEach(() => {
  for (const s of servers.splice(0)) s.close()
})

async function serve(handler: (req: IncomingMessage, res: ServerResponse) => void): Promise<string> {
  const server = createServer(handler)
  servers.push(server)
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}

const secrets = (keys: Record<string, string> = {}): SecretStore =>
  ({
    has: async (id: string) => id in keys,
    get: async (id: string) => keys[id],
    set: async () => undefined,
    delete: async () => undefined,
    backend: () => 'os-keychain'
  }) as unknown as SecretStore

async function setup(provider: Partial<ProviderConfig>, keys: Record<string, string> = {}) {
  const dir = await tempDir('aif-models-')
  const store = new ProviderStore(join(dir, 'providers.json'))
  const settings = new SettingsStore(join(dir, 'settings.json'))
  await settings.set(SettingsSchema.parse({}))
  await store.save(ProviderConfigSchema.parse({ id: 'p', name: 'Local', kind: 'openai-compatible', requiresKey: false, ...provider }))
  return new ProviderRegistry(store, secrets(keys), settings)
}

const json = (res: ServerResponse, body: unknown): void => {
  res.setHeader('content-type', 'application/json')
  res.end(JSON.stringify(body))
}

describe('model discovery', () => {
  it('lists the models of a local server without a key and sends no credentials', async () => {
    let auth: string | undefined
    let path = ''
    const baseUrl = await serve((req, res) => {
      auth = req.headers.authorization
      path = req.url ?? ''
      json(res, { object: 'list', data: [{ id: 'llama3.2:3b' }, { id: 'qwen2.5-coder:7b' }] })
    })
    const result = await (await setup({ baseUrl: `${baseUrl}/v1` })).listModels('p')
    expect(result).toEqual({ ok: true, models: ['llama3.2:3b', 'qwen2.5-coder:7b'], source: 'remote' })
    expect(path).toBe('/v1/models')
    expect(auth).toBeUndefined()
  })

  it('sends the key as a bearer token when one is stored', async () => {
    let auth: string | undefined
    const baseUrl = await serve((req, res) => {
      auth = req.headers.authorization
      json(res, { data: [{ id: 'gpt-x' }] })
    })
    const result = await (await setup({ baseUrl, requiresKey: true }, { p: 'sk-secret' })).listModels('p')
    expect(result.models).toEqual(['gpt-x'])
    expect(auth).toBe('Bearer sk-secret')
  })

  it('does not call out when a key is required and none is stored', async () => {
    let calls = 0
    const baseUrl = await serve((_req, res) => {
      calls++
      json(res, { data: [] })
    })
    const result = await (await setup({ baseUrl, requiresKey: true, models: ['saved'] })).listModels('p')
    expect(calls).toBe(0)
    expect(result).toMatchObject({ ok: false, source: 'stored', models: ['saved'] })
  })

  it('reads the Anthropic listing with the key in the right header', async () => {
    let headers: IncomingMessage['headers'] = {}
    const baseUrl = await serve((req, res) => {
      headers = req.headers
      json(res, { data: [{ id: 'claude-sonnet-5-5' }], has_more: false })
    })
    const result = await (await setup({ kind: 'anthropic-api', baseUrl, requiresKey: true }, { p: 'k' })).listModels('p')
    expect(result.models).toEqual(['claude-sonnet-5-5'])
    expect(headers['x-api-key']).toBe('k')
    expect(headers['anthropic-version']).toBe('2023-06-01')
  })

  it('falls back to the saved list, without leaking the key, when the endpoint fails', async () => {
    const baseUrl = await serve((_req, res) => {
      res.statusCode = 401
      res.end('bad key sk-secret')
    })
    const result = await (await setup({ baseUrl, requiresKey: true, models: ['saved'] }, { p: 'sk-secret' })).listModels('p')
    expect(result).toMatchObject({ ok: false, source: 'stored', models: ['saved'] })
    expect(result.message).toMatch(/rejected the credentials/)
  })

  it('falls back when the answer is not a model list', async () => {
    const notJson = await serve((_req, res) => res.end('<html>nope</html>'))
    const wrongShape = await serve((_req, res) => json(res, { models: ['x'] }))
    for (const baseUrl of [notJson, wrongShape]) {
      const result = await (await setup({ baseUrl, models: ['saved'] })).listModels('p')
      expect(result).toMatchObject({ ok: false, source: 'stored', models: ['saved'] })
    }
  })

  it('reports an unreachable server instead of throwing', async () => {
    const result = await (await setup({ baseUrl: 'http://127.0.0.1:1/v1' })).listModels('p')
    expect(result.ok).toBe(false)
    expect(result.source).toBe('stored')
  })

  it('returns the saved list for a CLI provider and for an unknown one', async () => {
    const registry = await setup({ kind: 'cli', command: 'x', models: ['sonnet'] })
    expect(await registry.listModels('p')).toEqual({ ok: true, models: ['sonnet'], source: 'stored' })
    expect((await registry.listModels('nope')).ok).toBe(false)
  })
})

describe('sanitizeModelIds', () => {
  it('keeps printable, bounded, unique strings and drops the rest', () => {
    const out = sanitizeModelIds(['a', ' a ', 'b\nc', 'x'.repeat(201), '', 7, null, { id: 'z' }, 'ok:1'])
    expect(out).toEqual(['a', 'ok:1'])
  })

  it('caps the list', () => {
    const many = Array.from({ length: MAX_LISTED_MODELS + 50 }, (_, i) => `m${i}`)
    expect(sanitizeModelIds(many)).toHaveLength(MAX_LISTED_MODELS)
  })
})

describe('renderer model helpers', () => {
  it('merges detected models first without duplicates', () => {
    expect(mergeModels(['b', 'a'], ['a', 'c', ' ', 'b'])).toEqual(['b', 'a', 'c'])
  })

  it('asks again when the endpoint or the key situation changes', () => {
    const base = { id: 'p', baseUrl: 'http://x', requiresKey: true, hasSecret: false }
    expect(modelListKey(base)).not.toBe(modelListKey({ ...base, hasSecret: true }))
    expect(modelListKey(base)).not.toBe(modelListKey({ ...base, baseUrl: 'http://y' }))
    expect(modelListKey(base)).toBe(modelListKey({ ...base }))
  })
})
