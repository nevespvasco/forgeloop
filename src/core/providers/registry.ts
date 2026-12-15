import type { Factory, ModelListResult, ProviderConfig, ProviderTestResult, ProviderView } from '@shared/domain'
import { isCommandProvider, modelLevels } from '@shared/domain-helpers'
import { resolveStepModel } from '@shared/model-strategy'
import type { ModelSelector, ResolvedProvider } from '../engine/engine'
import { AppError, errorMessage } from '../errors'
import type { SecretStore } from '../store/secrets'
import type { ProviderStore, SettingsStore } from '../store/stores'
import { AnthropicProvider } from './anthropic'
import type { BridgeLauncher } from './approval-bridge/server'
import { CliProvider } from './cli'
import { isClaudeCli } from './command-access'
import { findExecutable } from './executable'
import { AcpProvider } from './acp/provider'
import { OpenAICompatibleProvider } from './openai'
import type { ModelProvider } from './types'

export function createProvider(config: ProviderConfig, secret: string | undefined, fetchImpl: typeof fetch = fetch, bridge?: BridgeLauncher): ModelProvider {
  switch (config.kind) {
    case 'anthropic-api':
      return new AnthropicProvider(config, secret, fetchImpl)
    case 'openai-compatible':
      return new OpenAICompatibleProvider(config, secret, fetchImpl)
    case 'cli':
      return new CliProvider(config, bridge)
    case 'acp':
      return new AcpProvider(config)
  }
}

/** What the caller knows about a model call (see `ModelSelector`). */
export type ProviderSelector = ModelSelector

/** Looks up configured providers and resolves which one (and which model) a step should use. */
export class ProviderRegistry {
  constructor(
    private readonly store: ProviderStore,
    private readonly secrets: SecretStore,
    private readonly settings: SettingsStore,
    private readonly fetchImpl: typeof fetch = fetch,
    /** How to start the approval script, when the host has one (ADR-0034). Without it questions to the user are refused. */
    private readonly bridge?: BridgeLauncher
  ) {}

  async views(): Promise<ProviderView[]> {
    const configs = await this.store.list()
    return Promise.all(configs.map(async (c) => ({ ...c, hasSecret: await this.secrets.has(c.id) })))
  }

  async view(id: string): Promise<ProviderView> {
    const config = await this.store.get(id)
    if (!config) throw new AppError('Provider not found.', 'not-found')
    return { ...config, hasSecret: await this.secrets.has(id) }
  }

  async isUsable(config: ProviderConfig): Promise<boolean> {
    if (!config.enabled) return false
    if (isCommandProvider(config)) return !!config.command && findExecutable(config.command) !== null
    return !config.requiresKey || (await this.secrets.has(config.id))
  }

  /** Order: step > run override > factory tier row > factory default > app default > first usable provider (see `resolveStepModel`). */
  async resolve(selector: ProviderSelector, factory: Factory): Promise<ResolvedProvider> {
    const all = await this.store.list()
    const settings = await this.settings.get()
    const input = {
      step: { kind: selector.kind, providerId: selector.providerId, model: selector.model, ...(selector.tier ? { tier: selector.tier } : {}) },
      ...(selector.escalate ? { escalate: true } : {}),
      override: selector.override,
      factory,
      // `null` = the run froze "no tier tables"; `undefined` = not a run, use what Settings says now.
      providerTierModels: selector.providerTierModels === null ? undefined : (selector.providerTierModels ?? settings.providerTierModels),
      levels: modelLevels(settings.modelLevels),
      defaultProviderId: settings.defaultProviderId,
      providers: all
    }
    let resolution = resolveStepModel(input)
    if (!resolution.providerId) {
      // Nothing named a provider: the first usable one runs the step, and its own tier model applies.
      let autoProviderId: string | undefined
      for (const candidate of all) if (await this.isUsable(candidate)) { autoProviderId = candidate.id; break }
      if (autoProviderId) resolution = resolveStepModel({ ...input, autoProviderId })
    }
    const layer = resolution.source.provider
    let config: ProviderConfig | undefined
    if (resolution.providerId) {
      config = all.find((p) => p.id === resolution.providerId)
      if (!config) {
        if (layer === 'factory') throw new AppError(`This factory's provider "${resolution.providerId}" no longer exists.`, 'config')
        throw new AppError(`Provider "${resolution.providerId}" no longer exists. Pick another one for this step.`, 'config')
      }
    } else {
      for (const candidate of all) if (await this.isUsable(candidate)) { config = candidate; break }
    }
    if (!config)
      throw new AppError('No AI provider is ready. Open Settings → Providers, add an API key or enable a CLI.', 'config')
    if (!config.enabled) throw new AppError(`Provider "${config.name}" is disabled. Enable it in Settings → Providers.`, 'config')

    const secret = await this.secrets.get(config.id)
    // `auto` picked its provider only now, so the provider default model is known only now as well.
    const model = resolution.model ?? (config.defaultModel || undefined)
    // An ACP agent edits through its own tools, and the run's policy says whether it may (ADR-0053).
    const canEditProject = config.kind === 'acp' || (config.kind === 'cli' && !!config.editArgs?.length)
    const supportsCommandAccess = canEditProject && isClaudeCli(config)
    return {
      provider: createProvider(config, secret, this.fetchImpl, this.bridge),
      providerId: config.id,
      providerName: config.name,
      model,
      source: resolution.source,
      ...(config.pricing ? { pricing: config.pricing } : {}),
      ...(canEditProject ? { canEditProject: true } : {}),
      ...(isClaudeCli(config) ? { continuesSessions: true } : {}),
      ...(config.kind === 'acp' ? { asksPermission: true, ...(config.commandAccess ? { commandAccess: config.commandAccess } : {}), supportsCommandAccess: true } : {}),
      ...(supportsCommandAccess ? { supportsCommandAccess: true, ...(config.commandAccess ? { commandAccess: config.commandAccess } : {}) } : {})
    }
  }

  async test(id: string, model?: string): Promise<ProviderTestResult> {
    const config = await this.store.get(id)
    if (!config) return { ok: false, message: 'Provider not found.' }
    if (isCommandProvider(config)) {
      const found = config.command ? findExecutable(config.command) : null
      if (!found) return { ok: false, message: `Command "${config.command ?? ''}" was not found on this machine.` }
    } else if (config.requiresKey && !(await this.secrets.has(id))) {
      return { ok: false, message: 'No API key stored for this provider.' }
    }
    const provider = createProvider(config, await this.secrets.get(id), this.fetchImpl)
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 45_000)
    const started = Date.now()
    let text = ''
    try {
      for await (const chunk of provider.generate({
        prompt: 'Reply with the single word: ok',
        model: model || config.defaultModel || undefined,
        signal: controller.signal
      })) {
        if (chunk.type === 'text') text += chunk.text
        if (text.length > 200) break
      }
      return { ok: true, message: 'Connection works.', sample: text.trim().slice(0, 120), latencyMs: Date.now() - started }
    } catch (error) {
      const message = controller.signal.aborted ? 'Timed out after 45 seconds.' : errorMessage(error)
      return { ok: false, message, latencyMs: Date.now() - started }
    } finally {
      clearTimeout(timer)
    }
  }

  /**
   * The models a provider offers, asked of its own endpoint (ADR-0040). Falls back to the list saved with the
   * provider, with a readable reason, when there is nothing to ask or the endpoint does not answer.
   */
  async listModels(id: string): Promise<ModelListResult> {
    const config = await this.store.get(id)
    if (!config) return { ok: false, models: [], source: 'stored', message: 'Provider not found.' }
    const stored = [...config.models]
    if (isCommandProvider(config)) return { ok: true, models: stored, source: 'stored' }
    if (config.requiresKey && !(await this.secrets.has(id)))
      return { ok: false, models: stored, source: 'stored', message: 'Add an API key to detect models.' }
    const provider = createProvider(config, await this.secrets.get(id), this.fetchImpl)
    if (!provider.listModels) return { ok: true, models: stored, source: 'stored' }
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 10_000)
    try {
      return { ok: true, models: await provider.listModels(controller.signal), source: 'remote' }
    } catch (error) {
      const message = controller.signal.aborted ? 'Timed out after 10 seconds.' : errorMessage(error)
      return { ok: false, models: stored, source: 'stored', message }
    } finally {
      clearTimeout(timer)
    }
  }
}
