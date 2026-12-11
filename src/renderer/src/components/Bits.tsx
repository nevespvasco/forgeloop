import type { AnchorHTMLAttributes, ReactNode } from 'react'
import { Icon, type IconName } from './Icon'
import { CopyButton } from './CopyButton'
import { LogoLoader } from './LogoLoader'

/** "—" for a value that is not there. One dash everywhere, hidden from screen readers' "dash dash" with a real word. */
export function EmptyValue({ label = 'none' }: { label?: string }) {
  return <span className="faint empty-value" role="img" aria-label={label}>—</span>
}

/** A short git id: 7 characters, monospace, the full id on hover and one click to copy. */
export function Sha({ value, copy }: { value: string; copy?: boolean }) {
  return (
    <span className="sha">
      <code className="mono" title={value}>{value.slice(0, 7)}</code>
      {copy ? <CopyButton text={value} label="Copy commit id" /> : null}
    </span>
  )
}

/** A folder or file path: a leading icon, the end of the path kept visible when it is cut, the whole path on hover. */
export function PathLabel({ path, icon = 'folder', className }: { path: string; icon?: IconName; className?: string }) {
  return (
    <span className={`path-label${className ? ` ${className}` : ''}`} title={path}>
      <Icon name={icon} size={13} />
      <code className="path-label__text">{path}</code>
    </span>
  )
}

/** While a model works on something the user waits for: the loader and one line, announced politely. */
export function BusyState({ children, size = 56 }: { children: ReactNode; size?: number }) {
  return (
    <div className="busy-state" role="status">
      <LogoLoader size={size} />
      <p className="muted">{children}</p>
    </div>
  )
}

/** A box above a page or a section with an icon, a title, a line and actions: first-run notes and onboarding. */
export function Banner({ icon, title, children, actions, tone = 'neutral' }: { icon: IconName; title: ReactNode; children?: ReactNode; actions?: ReactNode; tone?: 'neutral' | 'accent' }) {
  return (
    <section className={`banner banner--${tone}`}>
      <span className="banner__icon"><Icon name={icon} size={18} /></span>
      <div className="banner__text">
        <h2 className="banner__title">{title}</h2>
        {children ? <p className="muted">{children}</p> : null}
      </div>
      {actions ? <div className="banner__actions">{actions}</div> : null}
    </section>
  )
}

/** A link to a page outside the app: opens in a new tab without leaking the referrer, with the "external" icon. `button` dresses it as a small button. */
export function ExternalLink({ href, children, button, ...rest }: Omit<AnchorHTMLAttributes<HTMLAnchorElement>, 'target' | 'rel'> & { href: string; button?: boolean }) {
  return (
    <a className={`external-link${button ? ' btn btn--secondary btn--sm' : ''}${rest.className ? ` ${rest.className}` : ''}`} {...rest} href={href} target="_blank" rel="noreferrer noopener">
      {children}
      <Icon name="external" size={12} />
    </a>
  )
}

/** Small caps label above a group: the same text style as every other overline. */
export function Overline({ as: Tag = 'h3', children, className }: { as?: 'h2' | 'h3' | 'h4' | 'p' | 'span'; children: ReactNode; className?: string }) {
  return <Tag className={`overline${className ? ` ${className}` : ''}`}>{children}</Tag>
}
