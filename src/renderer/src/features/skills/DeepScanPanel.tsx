import { useEffect, useState } from 'react'
import type { SkillDeepScan, SkillQuery, SkillRef } from '@shared/skills'
import { api } from '@/api'
import { Button } from '@/components/Button'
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
      <div className="skill-review__meta">
        <Button size="sm" icon="shield" loading={busy} disabled={!status.data.ready} onClick={() => void run()}>Deep scan</Button>
        <span className="muted">{status.data.cloud ? 'Also sends this skill’s text to the cloud analyzer.' : 'Runs the installed scanner on this computer.'}</span>
      </div>
      {error ? <p className="field__error" role="alert">{error}</p> : null}
      {!status.data.ready ? <p className="field__hint">{status.data.detail}</p> : null}
      {result ? (
        result.findings.length > 0 ? (
          <SkillFindings findings={result.findings} title={`Deep scan found ${result.findings.length}`} />
        ) : (
          <p className="muted" role="status">The deep scan ({result.analyzers.join(', ') || 'scanner'}) found nothing. That does not make a skill safe.</p>
        )
      ) : null}
    </div>
  )
}
