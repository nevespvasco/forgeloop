import type { ApprovalDecision } from '../src/shared/api'
import { FactorySchema, type Factory, type Step } from '../src/shared/domain'
import { createRun, type EngineEvent, type EngineHost } from '../src/core/engine/engine'
import { nodeWorkspace } from '../src/core/engine/node-workspace'
import type { Chunk, GenerateRequest, ModelProvider } from '../src/core/providers/types'

export type { ApprovalDecision, EngineEvent, GenerateRequest, ModelProvider }

export const step = (s: Partial<Step> & Pick<Step, 'id' | 'prompt'>): Step => ({
  title: s.id, kind: 'custom', system: '', gate: 'none', remember: false, disabled: false, ...s
})

export function factory(steps: Step[], extra: Partial<Factory> = {}): Factory {
  return FactorySchema.parse({ id: 'f1', name: 'Test', createdAt: 1, updatedAt: 1, steps, ...extra })
}

export type Script = (req: GenerateRequest, call: number) => string | Error | Promise<string | Error>

export function scripted(script: Script): ModelProvider & { requests: GenerateRequest[] } {
  const requests: GenerateRequest[] = []
  return {
    id: 'fake', name: 'Fake', requests,
    async *generate(req): AsyncGenerator<Chunk> {
      requests.push(req)
      const out = await script(req, requests.length)
      if (out instanceof Error) throw out
      for (const part of out.match(/.{1,5}/gs) ?? []) yield { type: 'text', text: part }
      yield { type: 'usage', usage: { inputTokens: 10, outputTokens: 5 } }
    }
  }
}

export function host(provider: ModelProvider, extra: Partial<EngineHost> = {}) {
  const events: EngineEvent[] = []
  const h: EngineHost = {
    resolveProvider: async (sel) => ({ provider, providerId: sel.providerId ?? 'fake', providerName: 'Fake', model: sel.model }),
    buildFiles: async () => 'FILES',
    buildMemory: async () => 'MEMORY',
    buildDiff: async () => 'DIFF',
    buildItem: async () => 'ITEM',
    runCommand: async () => ({ exitCode: 0, output: '', timedOut: false }),
    remember: async () => 'mem_1',
    requestApproval: async () => ({ action: 'approve' }),
    emit: (e) => void events.push(e),
    workspace: nodeWorkspace,
    ...extra
  }
  return { h, events }
}

export const run = (f: Factory, input = 'task') => createRun(f, input)

