import { useRef, useState } from 'react'
import type { ApprovalDecision } from '@shared/api'
import { api } from '@/api'
import { errorMessage } from '@/lib/errors'

/**
 * Sends one answer to a waiting step. The lock is a ref, so a second press before React has painted the disabled buttons is
 * dropped. It stays locked after a success: the gate closes and the panel goes away.
 */
export function useGateAnswer<Kind extends string>(runId: string, path: string) {
  const locked = useRef(false)
  const [busy, setBusy] = useState<Kind>()
  const [error, setError] = useState<string>()
  const send = async (kind: Kind, decision: ApprovalDecision): Promise<void> => {
    if (locked.current) return
    locked.current = true
    setBusy(kind)
    setError(undefined)
    try {
      await api.runs.resolveApproval(runId, path, decision)
    } catch (reason) {
      setError(errorMessage(reason))
      setBusy(undefined)
      locked.current = false
    }
  }
  return { busy, error, send }
}
