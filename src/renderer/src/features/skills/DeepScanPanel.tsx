import { useEffect, useState } from 'react'
import type { SkillDeepScan, SkillQuery, SkillRef } from '@shared/skills'
import { api } from '@/api'
import { Button } from '@/components/Button'
import { ErrorState } from '@/components/EmptyState'
import { Icon } from '@/components/Icon'
import { MetaRow } from '@/components/MetaRow'
import { SkeletonBlock } from '@/components/Skeleton'
import { StatusLabel } from '@/components/StatusLabel'
import { useAsync } from '@/lib/hooks'
import { errorMessage } from '@/lib/errors'
import { SkillFindings } from './SkillFindings'

/**
 * "Deep scan" for one skill, shown only when the optional scanner is switched on (Settings → Skills). It runs when pressed, never
 * by itself, and what it finds is shown beside the built-in findings as a hint; it does not change trust.
 */
export function DeepScanPanel({ skill, query }: { skill: SkillRef; query: SkillQuery }) {
  const status = useAsync(() => api.skills.scannerStatus(), [])
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<SkillDeepScan>()
  const [error, setError] = useState<string>()
  // Another skill: forget the last answer.
  useEffect(() => {
    setResult(undefined)
    setError(undefined)
  }, [skill.name, skill.source])

  if (status.error) return <ErrorState compact title="Could not check the skill scanner" message={status.error} onRetry={status.reload} />
  if (status.loading && !status.data) return <SkeletonBlock rows={1} label="Checking the skill scanner" />
  if (!status.data?.enabled) return null
  const run = async (): Promise<void> => {
    setBusy(true)
    setError(undefined)
    try {
      setResult(await api.skills.deepScan(skill, query))
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="stack" aria-label="Deep scan">
      <div className="deep-scan__bar">
        <Button size="sm" icon="shield" loading={busy} disabled={!status.data.ready} onClick={() => void run()}>Deep scan</Button>
        <MetaRow tone="muted" items={[status.data.cloud ? 'Also sends this skill’s text to the cloud analyzer.' : 'Runs the installed scanner on this computer.']} />
      </div>
      {error ? (
        <div className="callout callout--error" role="alert">
          <Icon name="alert" size={16} />
          <div className="callout__body">{error}</div>
        </div>
      ) : null}
      {!status.data.ready ? <MetaRow tone="muted" items={[status.data.detail]} /> : null}
      {result ? (
        result.findings.length > 0 ? (
          <SkillFindings findings={result.findings} title={`Deep scan found ${result.findings.length}`} />
        ) : (
          <div role="status">
            <StatusLabel icon="info">The deep scan ({result.analyzers.join(', ') || 'scanner'}) found nothing. That does not make a skill safe.</StatusLabel>
          </div>
        )
      ) : null}
    </div>
  )
}
