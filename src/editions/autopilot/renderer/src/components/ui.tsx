import { createContext, forwardRef, useContext, useId, type ReactNode } from 'react'
import { Badge, Button as KitButton, Callout, DropdownMenu, IconButton, Skeleton, Switch, TabsList, TabsTrigger, type ButtonProps, type DropdownMenuEntry } from 'aifactory-ui'
import { ChevronLeft, Ellipsis, ExternalLink } from 'lucide-react'
import type { Tone } from '../lib/work'

/**
 * The few patterns every screen is made of (ADR-0178). Kit components wherever there is one; these only fix what the kit leaves to the app:
 * its density, the accent on the primary action, and rows that hold a sentence and a control.
 */

const cx = (...parts: (string | false | undefined)[]): string => parts.filter(Boolean).join(' ')

/** The kit's button at this app's height. The primary one is in the accent, which marks the one thing to do on a screen (ADR-0019). */
export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button({ className, size = 'md', variant = 'secondary', type = 'button', ...rest }, ref) {
  return <KitButton ref={ref} type={type} size={size} variant={variant} className={cx('btn', size === 'sm' ? 'btn--sm' : 'btn--md', `btn--${variant}`, className)} {...rest} />
})

/** A link to a page outside the app, drawn as a button. */
export function LinkButton({ href, variant = 'secondary', size = 'md', children }: { href: string; variant?: 'primary' | 'secondary' | 'ghost'; size?: 'sm' | 'md'; children: ReactNode }) {
  return (
    <a className={cx('ap-linkbtn btn', size === 'sm' ? 'btn--sm' : 'btn--md', `btn--${variant}`)} href={href} target="_blank" rel="noreferrer">
      {children}
      <ExternalLink aria-hidden="true" />
      <span className="sr-only">(opens in the browser)</span>
    </a>
  )
}

/** What the frame puts on every page: the controls at the end of its header row, a line under it, and whether two panes fit side by side. */
export const Frame = createContext<{ controls?: ReactNode; notice?: ReactNode; wide: boolean }>({ wide: true })

/** A page fills the window: one header row, then a body that scrolls. `split` leaves the body to panes that scroll on their own. */
export function Page({ head, split, className, children }: { head: ReactNode; split?: boolean; className?: string; children: ReactNode }) {
  const { notice } = useContext(Frame)
  return (
    <div className="ap-page">
      {head}
      {notice}
      {split ? <div className="ap-split">{children}</div> : <div className={cx('ap-body', className)}>{children}</div>}
    </div>
  )
}

/** The one header row of a page: its name, what narrows it (tabs, a filter), its actions, and the app's own controls at the far end. */
export function PageHead({ title, children, actions }: { title: string; children?: ReactNode; actions?: ReactNode }) {
  const { controls } = useContext(Frame)
  return (
    <header className="ap-head">
      <h1>{title}</h1>
      <div className="ap-head__mid">{children}</div>
      <div className="ap-actions">
        {actions}
        {controls}
      </div>
    </header>
  )
}

/** What is open next to a list: its name and state, a line of facts, and what can be done with it. */
export function DetailHead({ title, context, back, actions, badge }: { title: ReactNode; context?: ReactNode; back?: { label: string; onClick(): void }; actions?: ReactNode; badge?: ReactNode }) {
  return (
    <header className="ap-detail__head">
      <div className="ap-detail__text">
        {back ? (
          <button type="button" className="ap-back" onClick={back.onClick}>
            <ChevronLeft aria-hidden="true" />
            {back.label}
          </button>
        ) : null}
        <div className="ap-detail__title">
          <h2>{title}</h2>
          {badge}
        </div>
        {context ? <p>{context}</p> : null}
      </div>
      {actions ? <div className="ap-actions">{actions}</div> : null}
    </header>
  )
}

/** A named part of a page. `card={false}` when what is inside draws its own surface. */
export function Section({ title, hint, action, card = true, tone, children, id }: { title?: ReactNode; hint?: ReactNode; action?: ReactNode; card?: boolean; tone?: 'danger'; children: ReactNode; id?: string }) {
  const heading = useId()
  return (
    <section className="ap-section" aria-labelledby={title ? heading : undefined} data-tone={tone} id={id}>
      {title || action ? (
        <div className="ap-section__head">
          <div>
            {title ? <h3 id={heading}>{title}</h3> : null}
            {hint ? <p>{hint}</p> : null}
          </div>
          {action}
        </div>
      ) : null}
      {card ? <div className="ap-panel">{children}</div> : children}
    </section>
  )
}

/** One line of a panel: what it is, a short line about it, and its control. */
export function Row({ label, hint, children, stack }: { label: ReactNode; hint?: ReactNode; children?: ReactNode; stack?: boolean }) {
  return (
    <div className="ap-item" data-stack={stack || undefined}>
      <div className="ap-item__text">
        <span className="ap-item__label">{label}</span>
        {hint ? <span className="ap-item__hint">{hint}</span> : null}
      </div>
      {children ? <div className="ap-item__control">{children}</div> : null}
    </div>
  )
}

/** An on/off choice: the whole line is the label, and the line under it is read with the switch. */
export function SwitchRow({ label, hint, checked, onChange, disabled }: { label: string; hint?: ReactNode; checked: boolean; onChange(next: boolean): void; disabled?: boolean }) {
  const id = useId()
  return (
    <div className="ap-item">
      <div className="ap-item__text">
        <label className="ap-item__label" htmlFor={id}>{label}</label>
        {hint ? <span className="ap-item__hint" id={`${id}-hint`}>{hint}</span> : null}
      </div>
      <div className="ap-item__control">
        <Switch id={id} aria-describedby={hint ? `${id}-hint` : undefined} checked={checked} onCheckedChange={onChange} disabled={disabled} />
      </div>
    </div>
  )
}

const VARIANT = { neutral: 'neutral', accent: 'info', info: 'info', success: 'success', warning: 'warning', error: 'danger' } as const

/** A state: always a word, the colour only helps to find it. */
export function Status({ tone, children, live }: { tone: Tone; children: ReactNode; live?: boolean }) {
  return <Badge className="ap-status" data-tone={tone} variant={VARIANT[tone]} dot pulse={live}>{children}</Badge>
}

/** The same state inside a list, without a box of its own. */
export function State({ tone, children }: { tone: Tone; children: ReactNode }) {
  return <span className="ap-dot" data-tone={tone}>{children}</span>
}

/** The rare actions of a row or a page. Always visible; the last one is the destructive one (ADR-0079). */
export function MoreMenu({ label, items, disabled }: { label: string; items: DropdownMenuEntry[]; disabled?: boolean }) {
  if (items.length === 0) return null
  return (
    <DropdownMenu items={items} align="end" disabled={disabled} labels={{ menu: label }}>
      <IconButton aria-label={label} className="btn--icon-md" disabled={disabled}><Ellipsis aria-hidden="true" /></IconButton>
    </DropdownMenu>
  )
}

export function Loading({ label, lines = 3 }: { label: string; lines?: number }) {
  return (
    <div className="ap-loading" role="status" aria-busy="true">
      <span className="sr-only">{label}</span>
      {Array.from({ length: lines }, (_, i) => <Skeleton key={i} shape="block" width="100%" height={44} animated />)}
    </div>
  )
}

export function ErrorNote({ title, children, onRetry, onDismiss }: { title?: string; children: ReactNode; onRetry?: () => void; onDismiss?: () => void }) {
  const action = onRetry ? <Button size="sm" onClick={onRetry}>Try again</Button> : onDismiss ? <Button size="sm" onClick={onDismiss}>Dismiss</Button> : undefined
  return <Callout tone="danger" title={title} action={action}>{children}</Callout>
}

/** The tabs of a page: underlined in the accent, scrolling sideways when they do not fit. */
export function TabBar({ label, tabs }: { label: string; tabs: readonly { id: string; label: string; count?: number }[] }) {
  return (
    <TabsList aria-label={label} className="ap-tabs">
      {tabs.map((t) => (
        <TabsTrigger key={t.id} value={t.id} {...(t.count ? { count: t.count, hot: true } : {})}>{t.label}</TabsTrigger>
      ))}
    </TabsList>
  )
}

/** What is not saved yet, always in view while there is something to save. */
export function SaveBar({ busy, problem, disabled, onSave, onDiscard }: { busy: boolean; problem?: string; disabled?: string; onSave(): void; onDiscard(): void }) {
  return (
    <div className="ap-savebar" role="region" aria-label="Unsaved changes">
      <p role={problem ? 'alert' : undefined} data-tone={problem ? 'error' : undefined}>{problem ?? disabled ?? 'Unsaved changes'}</p>
      <div className="ap-actions">
        <Button onClick={onDiscard} disabled={busy}>Discard</Button>
        <Button variant="primary" loading={busy} disabled={Boolean(disabled)} onClick={onSave}>Save</Button>
      </div>
    </div>
  )
}
