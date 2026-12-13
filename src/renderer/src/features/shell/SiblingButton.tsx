import { useEffect } from 'react'
import { AutopilotMark } from '@shared/ui/BrandMarks'
import { SiblingSwitchView } from '@shared/ui/SiblingSwitch'
import { Tooltip } from '@/components/Tooltip'
import { shortcutText } from '@/lib/platform'
import { useSibling } from '@/state/sibling'

export const SIBLING_SHORTCUT = 'mod+shift+o'

/**
 * The switch to the other app, always at the top of the sidebar (ADR-0111). What it looks like is `shared/ui/SiblingSwitch.tsx`;
 * this gives it the store, the other app's mark and, on the collapsed rail, this app's tooltip. The window only asks; the main
 * process finds and starts the app.
 */
export function SiblingButton({ collapsed }: { collapsed: boolean }) {
  const app = useSibling((s) => s.app)
  const phase = useSibling((s) => s.phase)
  const press = useSibling((s) => s.press)
  const dismiss = useSibling((s) => s.dismiss)
  const download = useSibling((s) => s.download)

  useEffect(() => {
    void useSibling.getState().refresh()
    const onFocus = (): void => void useSibling.getState().refresh()
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [])

  return (
    <SiblingSwitchView
      switcher={{ app, phase, press: () => void press(), dismiss, download: () => void download() }}
      mark={<AutopilotMark size={16} />}
      color="#2fd0b0"
      shortcut={shortcutText(SIBLING_SHORTCUT)}
      noticeAlign="left"
      buttonClass="btn btn--sm"
      wrapPill={
        collapsed
          ? (pill, label) => (
              <Tooltip label={label} shortcut={SIBLING_SHORTCUT} side="right">
                {pill}
              </Tooltip>
            )
          : undefined
      }
    />
  )
}
