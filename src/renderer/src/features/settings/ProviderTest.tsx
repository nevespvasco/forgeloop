import { useEffect, useState } from 'react'
import { SuggestInput } from 'aifactory-ui'
import type { ProviderConfig, ProviderTestResult } from '@shared/domain'
import { isCommandProvider } from '@shared/domain-helpers'
import { api } from '@/api'
import { Button } from '@/components/Button'
import { Callout } from '@/components/Callout'
import { Icon } from '@/components/Icon'
import { errorMessage } from '@/lib/errors'
import { testFailureHint } from '@/lib/providerStatus'
import type { ModelOptions } from '@/lib/useModelOptions'
import { useProviderTests } from '@/state/providerTests'

/** Sends a tiny prompt with the saved settings, so a pass proves the address, the key or login, and the model. */
export function ProviderTest({ config, models, ensureSaved, unsaved }: { config: ProviderConfig; models: ModelOptions; ensureSaved(): Promise<boolean>; unsaved: boolean }) {
  const [model, setModel] = useState(config.defaultModel)
  // A provider with no default model (a local server, say) tests with the first model it reports.
  const firstModel = models.options[0]
  useEffect(() => {
    if (firstModel) setModel((current) => current || firstModel)
  }, [firstModel])
  const [testing, setTesting] = useState(false)
  const [result, setResult] = useState<ProviderTestResult>()

  const test = async (): Promise<void> => {
    setTesting(true)
    setResult(undefined)
    try {
      if (!(await ensureSaved())) return
      const tested = await api.providers.test(config.id, model.trim() || undefined)
      useProviderTests.getState().record(config.id, tested, isCommandProvider(config) ? config.command : undefined)
      setResult(tested)
    } catch (error) {
      setResult({ ok: false, message: errorMessage(error) })
    } finally {
      setTesting(false)
    }
  }
  const hint = result && !result.ok ? testFailureHint(result.message) : undefined

  return (
    <section className="settings-part" aria-labelledby="test-heading">
      <h3 id="test-heading">Test connection</h3>
      <div className="settings-line">
        <div className="settings-part__model">
          <SuggestInput value={model} onValueChange={setModel} mono options={models.options} loading={models.loading} placeholder="Model (optional)" aria-label="Model to test" />
        </div>
        <Button icon="zap" loading={testing} onClick={() => void test()}>{unsaved ? 'Save and test' : 'Test connection'}</Button>
      </div>
      <p className="field__hint" role="status">
        {models.loading ? 'Detecting models…' : models.message && models.options.length === 0 ? models.message : 'Sends one tiny prompt.'}
      </p>
      {result ? (
        <Callout
          tone={result.ok ? 'success' : 'danger'}
          role={result.ok ? 'status' : 'alert'}
          icon={<Icon name={result.ok ? 'checkCircle' : 'errorCircle'} size={16} />}
          title={<>{result.ok ? 'Connected' : 'Connection failed'}{result.latencyMs !== undefined ? <span className="faint"> · {result.latencyMs} ms</span> : null}</>}
        >
          <div>{result.message}</div>
          {hint ? <p className="check__fix"><strong>Fix:</strong> {hint}</p> : null}
          {result.sample ? <pre className="settings-part__sample">{result.sample}</pre> : null}
        </Callout>
      ) : null}
    </section>
  )
}
