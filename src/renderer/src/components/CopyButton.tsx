import { CopyButton as KitCopyButton } from '@nevespvasco/dark-ui-kit'
import { errorMessage } from '@/lib/errors'
import { toast } from '@/state/toasts'

/** The kit's copy button, with the app's error toast for a clipboard that refuses. */
export function CopyButton({ text, label = 'Copy' }: { text: string | (() => string); label?: string }) {
  return <KitCopyButton text={text} labels={{ copy: label }} onError={(error) => toast.error('Could not copy', errorMessage(error))} />
}
