import { useEffect, useState } from 'react'
import type { Run } from '@shared/domain'
import { BUILT_IN_PRESETS, formatUsd } from '@shared/domain-helpers'
import { presetName } from '@shared/model-presets'
import { api } from '@/api'
import { Button } from '@/components/Button'
import { Callout } from '@/components/Callout'
import { Field, Select, Switch } from '@/components/Fields'
import { Modal } from '@/components/Modal'
import { errorMessage } from '@/lib/errors'
import { formatCount } from '@/lib/format'
import { useAsync } from '@/lib/hooks'
import { describeEstimate } from '@/lib/spend'
import { useCatalog } from '@/state/catalog'

/**
 * "Compare with another preset" (ADR-0148): the same task, the factory as it is now with the chosen preset, in a new worktree at the
 * commit this run started from. What it may cost is shown before anything starts, and a run whose folder had uncommitted changes
 * needs a second yes.
 */
export function CompareDialog({ run, open, onClose, onStarted }: { run: Run; open: boolean; onClose(): void; onStarted(runId: string): void }) {
  const saved = useCatalog((s) => s.settings.data?.savedPresets)
  const current = run.factory.modelPreset ?? 'balanced'
  const options = [...BUILT_IN_PRESETS.map((id) => ({ id, name: presetName(id, saved) })), ...(saved ?? []).map((p) => ({ id: p.id, name: p.name }))].filter((p) => p.id !== current)
  const [preset, setPreset] = useState(options[0]?.id ?? '')
  const [acceptDirty, setAcceptDirty] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const forecast = useAsync(() => (open ? api.spend.forecast({ factoryId: run.factoryId }) : Promise.resolve(undefined)), [open, run.factoryId])
  useEffect(() => {
    if (open) {
      setError(undefined)
      setAcceptDirty(false)
    }
  }, [open])

  const tokens = run.usage.inputTokens + run.usage.outputTokens
  const thisRun = `${run.usage.costUsd !== undefined ? `${formatUsd(run.usage.costUsd)}, ` : ''}${formatCount(tokens)} tokens`
  const estimate = forecast.data ? describeEstimate(forecast.data.estimate) : undefined
  const blocked = forecast.data?.check.blocking.map((b) => b.message).join(' ')
  const canStart = !!preset && !busy && !blocked && (!run.baseDirty || acceptDirty)

  const start = async (): Promise<void> => {
    setBusy(true)
    setError(undefined)
    try {
      const { runId } = await api.runs.compare(run.id, { preset, ...(run.baseDirty ? { acceptDirty } : {}) })
      onStarted(runId)
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Compare with another preset"
      description={`Runs the same task again with the factory as it is now and another model preset, in a new worktree at commit ${run.baseCommit?.slice(0, 7) ?? '?'}. It asks for approvals like any run.`}
      footer={
        <>
          <span className="spacer" />
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" icon="play" loading={busy} disabled={!canStart} onClick={() => void start()}>
            Start the comparison
          </Button>
        </>
      }
    >
      <Field label="Preset to compare with" hint={`This run used ${presetName(current, saved)}.`}>
        {(id) => (
          <Select id={id} value={preset} onChange={(e) => setPreset(e.target.value)}>
            {options.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </Select>
        )}
      </Field>
      <p className="muted">This run used {thisRun}.{estimate ? ` ${estimate}` : ''} Another preset can cost more or less.</p>
      {blocked ? <Callout tone="danger" role="alert" title="A daily limit is reached">{blocked}</Callout> : null}
      {run.baseDirty ? (
        <Switch
          checked={acceptDirty}
          onChange={setAcceptDirty}
          label="Compare anyway"
          description="The project had changes that were not committed when this run started. The comparison starts from the commit alone, so it will not see exactly the same code."
          showDescription
        />
      ) : null}
      {error ? <Callout tone="danger" role="alert" title="The comparison did not start">{error}</Callout> : null}
    </Modal>
  )
}
