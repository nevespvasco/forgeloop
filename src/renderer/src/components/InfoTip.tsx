import { useId } from 'react'
import { Icon } from './Icon'
import { Tooltip } from './Tooltip'

interface Props {
  /** The detail that does not need to be on screen all the time. Plain text, a sentence or two. */
  text: string
  /** What it is about: the button is named "More about <topic>". */
  topic: string
}

/**
 * A small "i" for the detail behind a short line of helper text. Shown on hover and keyboard focus; the text is also the
 * button's description, so a screen reader hears it without opening anything.
 */
export function InfoTip({ text, topic }: Props) {
  const descriptionId = useId()
  return (
    <Tooltip label={text} side="top" wrap>
      <button type="button" className="info-tip" aria-label={`More about ${topic}`} aria-describedby={descriptionId}>
        <Icon name="info" size={14} />
        <span id={descriptionId} className="sr-only">{text}</span>
      </button>
    </Tooltip>
  )
}
