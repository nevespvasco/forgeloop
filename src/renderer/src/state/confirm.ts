import { hotStore } from './hot'

export interface ConfirmOptions {
  title: string
  message: string
  confirmLabel?: string
  /** Styles the confirm button as destructive. */
  danger?: boolean
  /** A third choice between Cancel and the confirm button; `confirmWithChoice` then says `alternate: true` when it was taken. */
  alternateLabel?: string
  /** A box under the message (ticked at first when `checked`). `confirmWithChoice` resolves what it was left at. */
  checkbox?: { label: string; checked: boolean }
}

interface ConfirmState {
  request: (ConfirmOptions & { resolve: (result: ConfirmResult) => void }) | null
  /** The box as the user has it now (only meaningful while a request with a checkbox is open). */
  checked: boolean
  setChecked(checked: boolean): void
  close(ok: boolean, alternate?: boolean): void
}

export interface ConfirmResult {
  ok: boolean
  checked: boolean
  alternate?: boolean
}

export const useConfirmState = hotStore<ConfirmState>(import.meta.hot, 'confirm', (set, get) => ({
  request: null,
  checked: false,
  setChecked: (checked) => set({ checked }),
  close: (ok, alternate = false) => {
    get().request?.resolve({ ok, checked: get().checked, ...(alternate ? { alternate: true } : {}) })
    set({ request: null })
  }
}))

/** Promise-based confirmation, rendered by `<ConfirmHost />`. Resolves false when dismissed. */
export function confirm(options: ConfirmOptions): Promise<boolean> {
  return confirmWithChoice(options).then((r) => r.ok)
}

/** Like `confirm`, and also says whether the checkbox was ticked. Cancelling resolves `{ ok: false }`. */
export function confirmWithChoice(options: ConfirmOptions): Promise<ConfirmResult> {
  return new Promise((resolve) => {
    useConfirmState.getState().request?.resolve({ ok: false, checked: false })
    useConfirmState.setState({ request: { ...options, resolve }, checked: options.checkbox?.checked ?? false })
  })
}
