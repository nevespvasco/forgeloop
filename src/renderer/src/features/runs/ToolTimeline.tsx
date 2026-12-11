import { useMemo } from 'react'
import { ToolCallGroup } from '@nevespvasco/dark-ui-kit'
import type { AgentToolCall } from '@shared/domain'
import { toKitToolCall } from '@/kit/run'

/** What an ACP agent did during a step: the kit's tool call list, one row per call, with its arguments and result on demand. */
export function ToolTimeline({ calls }: { calls: readonly AgentToolCall[] | undefined }) {
  // The kit's list resyncs when the array changes, so the conversion is kept while the calls are the same.
  const items = useMemo(() => (calls ?? []).map(toKitToolCall), [calls])
  if (items.length === 0) return null
  return <ToolCallGroup className="toolcalls" aria-label="Agent tool calls" calls={items} runningLabel="Using tools…" />
}
