import { useEffect, useRef, useState } from 'react'
import { errorMessage } from '@/lib/errors'
import { toast } from '@/state/toasts'
import { IconButton } from './Button'

export function CopyButton({ text, label = 'Copy' }: { text: string | (() => string); label?: string }) {
  const [copied, setCopied] = useState(false)
  const timer = useRef<number>(0)
  useEffect(() => () => window.clearTimeout(timer.current), [])

  const copy = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(typeof text === 'function' ? text() : text)
      setCopied(true)
      window.clearTimeout(timer.current)
      timer.current = window.setTimeout(() => setCopied(false), 1500)
    } catch (error) {
      toast.error('Could not copy', errorMessage(error))
    }
  }

  return <IconButton key={copied ? 'copied' : 'idle'} className={copied ? 'btn--confirmed' : undefined} icon={copied ? 'check' : 'copy'} label={copied ? 'Copied' : label} size="sm" onClick={() => void copy()} />
}
