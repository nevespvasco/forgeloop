import { Kbd as KitKbd } from '@nevespvasco/dark-ui-kit'
import { shortcutParts } from '@/lib/platform'

/** Renders a shortcut such as `mod+k` as platform-appropriate key caps (the kit's cap, one per key). */
export function Kbd({ shortcut }: { shortcut: string }) {
  return (
    <span className="kbd-group" aria-hidden="true">
      {shortcutParts(shortcut).map((part, i) => (
        <KitKbd key={i} size="sm">
          {part}
        </KitKbd>
      ))}
    </span>
  )
}
