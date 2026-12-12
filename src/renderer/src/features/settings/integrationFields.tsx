import { useEffect, useState } from 'react'
import type { IntegrationKind, IntegrationStatus } from '@shared/domain'
import { api } from '@/api'
import { Badge } from '@/components/Badge'
import { Button } from '@/components/Button'
import { Field, TextInput } from '@/components/Fields'
import { Icon } from '@/components/Icon'
import { errorMessage } from '@/lib/errors'
import { describeSecretBackend } from '@/lib/secretStorage'
import { useCatalog } from '@/state/catalog'
import { confirm } from '@/state/confirm'
import { INTEGRATION_LABEL, useIntegrations } from '@/state/integrations'
import { toast } from '@/state/toasts'
import { SecretField } from '@nevespvasco/dark-ui-kit'
import { Callout } from '@/components/Callout'

/** Text box that saves on blur or Enter, and only when the value is valid. Typing is never overwritten. */
export function CommitField({
  id,
  value,
  placeholder,
  validate,
  onCommit,
  mono
}: {
  id: string
  value: string
  placeholder?: string
  /** Returns an error message, or undefined when the text is acceptable. */
  validate?(text: string): string | undefined
  onCommit(text: string): void
  mono?: boolean
}) {
  const [text, setText] = useState(value)
  const [error, setError] = useState<string>()
  useEffect(() => {
    setText(value)
    setError(undefined)
  }, [value])

  const commit = (): void => {
    const problem = validate?.(text)
    setError(problem)
    if (problem === undefined && text !== value) onCommit(text)
  }
  return (
    <>
      <TextInput
        id={id}
        mono={mono}
        value={text}
        placeholder={placeholder}
        spellCheck={false}
        autoComplete="off"
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-error` : undefined}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') commit()
          else if (e.key === 'Escape') {
            setText(value)
            setError(undefined)
          }
        }}
      />
      {error ? <p id={`${id}-error`} className="field__error" role="alert">{error}</p> : null}
    </>
  )
}

const credentialWord = (kind: IntegrationKind): string => (kind === 'typesafe' || kind === 'linear' ? 'API key' : kind === 'slack' ? 'webhook URL' : 'token')

/** The token is write-only: it can be replaced or removed, never read back. */
export function TokenField({ kind, status }: { kind: IntegrationKind; status: IntegrationStatus | undefined }) {
  const replace = useIntegrations((s) => s.replace)
  const [token, setToken] = useState('')
  const [busy, setBusy] = useState<'save' | 'remove'>()
  const label = INTEGRATION_LABEL[kind]
  const word = credentialWord(kind)
  const aWord = `${/^[aeiou]/i.test(word) ? 'an' : 'a'} ${word}`
  const backend = useCatalog((s) => s.appInfo?.secretBackend)
  const real = backend === undefined || backend === 'os-keychain'

  const save = async (): Promise<void> => {
    setBusy('save')
    try {
      replace(await api.integrations.setSecret(kind, token))
      setToken('')
      toast.success(`${label} ${word} saved`, `${real ? 'It is stored in your keychain.' : describeSecretBackend(backend).where} Use Test connection to check it.`)
    } catch (error) {
      toast.error(`Could not save the ${word}`, errorMessage(error))
    } finally {
      setBusy(undefined)
    }
  }
  const remove = async (): Promise<void> => {
    const ok = await confirm({
      title: `Remove the ${label} ${word}?`,
      message: `${label} stops working in Forgeloop until you add a ${word} again. The ${word} itself stays valid in ${label}; revoke it there if you no longer need it.`,
      confirmLabel: `Remove ${word}`,
      danger: true
    })
    if (!ok) return
    setBusy('remove')
    try {
      replace(await api.integrations.clearSecret(kind))
      toast.success(`${label} ${word} removed`)
    } catch (error) {
      toast.error(`Could not remove the ${word}`, errorMessage(error))
    } finally {
      setBusy(undefined)
    }
  }

  return (
    <Field
      label={`${label} ${word}`}
      hint={status?.hasSecret ? `${/^[aeiou]/i.test(word) ? 'An' : 'A'} ${word} is stored${real ? ' in your keychain' : ' (weak protection: no OS keychain found)'}. Paste a new one to replace it.` : real ? `Paste ${aWord}. It is encrypted with your keychain and never shown again.` : `Paste ${aWord}. ${describeSecretBackend(backend).where}`}
    >
      {(id) => (
        <div className="token-row">
          <SecretField labels={{ show: 'Show key', hide: 'Hide key' }}
            id={id}
            placeholder={status?.hasSecret ? '•••••••••••• (stored)' : `Paste ${word}`}
            value={token}
            onChange={(e) => setToken(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && token.trim() && !busy) {
                e.preventDefault()
                void save()
              }
            }}
          />
          {status?.hasSecret ? <Button variant="danger" icon="trash" loading={busy === 'remove'} disabled={busy === 'save'} onClick={() => void remove()}>Remove</Button> : null}
          <Button variant="primary" loading={busy === 'save'} disabled={token.trim() === '' || busy === 'remove'} onClick={() => void save()}>Save</Button>
        </div>
      )}
    </Field>
  )
}

export function Connection({ kind, status }: { kind: IntegrationKind; status: IntegrationStatus | undefined }) {
  const replace = useIntegrations((s) => s.replace)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<string>()

  const test = async (): Promise<void> => {
    setBusy(true)
    setFailure(undefined)
    try {
      replace(await api.integrations.test(kind))
    } catch (error) {
      setFailure(errorMessage(error))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="connection" aria-live="polite">
      <div className="connection__row">
        <Button icon="refresh" loading={busy} disabled={!status?.enabled || !status.configured} onClick={() => void test()}>Test connection</Button>
        {status ? (
          <span className="connection__state">
            {kind === 'obsidian' ? (
              status.configured ? <Badge tone="success" icon="checkCircle">Vault found</Badge> : <Badge tone="warning" icon="alert">No vault</Badge>
            ) : status.account ? <Badge tone="success" icon="checkCircle">Connected as {status.account}</Badge> : status.configured ? <Badge icon="key">{kind === 'typesafe' || kind === 'linear' ? 'Key stored' : kind === 'slack' ? 'Webhook stored' : 'Token stored'}</Badge> : <Badge tone="warning" icon="alert">{kind === 'typesafe' || kind === 'linear' ? 'No key' : kind === 'slack' ? 'No webhook' : 'No token'}</Badge>}
          </span>
        ) : null}
      </div>
      {status && !status.account ? <p className="muted connection__detail">{status.detail}</p> : null}
      {failure ? (
        <Callout tone="danger" role="alert" icon={<Icon name="errorCircle" size={16} />} title="Connection failed">
{failure}
</Callout>
      ) : null}
      {status?.warnings.map((warning) => (
        <Callout tone="warning" key={warning} role="note" icon={<Icon name="alert" size={16} />}>
{warning}
</Callout>
      ))}
      {status?.fix && !failure ? (
        <p className="check__fix"><Icon name="arrowRightSmall" size={13} /> <span><strong>Fix:</strong> {status.fix}</span></p>
      ) : null}
    </div>
  )
}
