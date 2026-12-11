import type { ReactNode } from 'react'

interface Props {
  /** The level or kind of step this row is about. */
  name: ReactNode
  /** Binds the name to the control as its label; leave it out when the control names itself (a picker with its own labels). */
  htmlFor?: string
  /** One line under the name: what the level is for. */
  note?: ReactNode
  /** The control: a model picker, a tier select. */
  children: ReactNode
}

/** A list item with a name on the left and the control that sets it on the right: the shape of every "one row per level" editor. */
export function ModelRow({ name, htmlFor, note, children }: Props) {
  return (
    <li className="model-row">
      <div className="model-row__kind">
        {htmlFor ? <label className="model-row__name" htmlFor={htmlFor}>{name}</label> : <span className="model-row__name">{name}</span>}
        {note ? <span className="model-row__note faint">{note}</span> : null}
      </div>
      {children}
    </li>
  )
}
