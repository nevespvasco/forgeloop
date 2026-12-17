import { Spinner as KitSpinner } from 'aifactory-ui'

/** The kit's spinner, in the colour of the text around it. */
export function Spinner({ size = 14 }: { size?: number }) {
  return <KitSpinner size={size} label="" style={{ color: 'inherit' }} />
}
