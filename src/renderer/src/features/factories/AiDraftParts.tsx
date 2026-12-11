import type { ReactNode } from 'react'
import type { Step } from '@shared/domain'
import { Badge } from '@/components/Badge'
import { BusyState } from '@/components/Bits'
import { Button } from '@/components/Button'
import { Checkbox } from '@/components/Checkbox'
import { Disclosure } from '@/components/Disclosure'
import { EmptyState } from '@/components/EmptyState'
import { MetaRow } from '@/components/MetaRow'
import { ProviderModelPicker, type ProviderChoice } from '@/components/ProviderModelPicker'
import { KindBadge } from '@/components/StatusLabel'
import { tierOptionLabel } from '@/lib/modelStrategy'
import { KIND_META } from '@/lib/steps'

/*
 * The parts the two "write with AI" dialogs share (draft a whole setup, add or change one step): which model writes it,
 * the wait, the line that says what was asked, and the list of proposed steps with a box each. One look for both.
 */

interface ModelProps {
  /** "Drafted with", "Written by". */
  verb: string
  providerName: string | undefined
  model: string | undefined
  /** The provider has no model chosen yet: the picker opens on its own and says so. */
  needsModel: boolean
  /** What the picker says while `needsModel`, for example "Pick one to draft the setup.". */
  needsModelHint: string
  choice: ProviderChoice
  onChoice(next: ProviderChoice): void
  fallbackProviderId: string | undefined
  changing: boolean
  onChangingChange(open: boolean): void
}

/** Which provider and model write the proposal, with a way to change them. */
export function AiModelLine({ verb, providerName, model, needsModel, needsModelHint, choice, onChoice, fallbackProviderId, changing, onChangingChange }: ModelProps) {
  const open = changing || needsModel
  return (
    <>
      <div className="ai-draft__model">
        <MetaRow
          tone="muted"
          items={[providerName ? <span key="provider">{verb} <strong>{providerName}</strong></span> : 'No provider is ready', model ? <span key="model" className="mono">{model}</span> : null]}
        />
        <Button variant="link" aria-expanded={open} onClick={() => onChangingChange(!changing)}>
          {open ? 'Done' : 'Change'}
        </Button>
      </div>
      {open ? (
        <div className="stack">
          {needsModel ? <p className="muted" role="status">{providerName} has no model chosen yet. {needsModelHint}</p> : null}
          <ProviderModelPicker value={choice} onChange={onChoice} inheritLabel="Factory default" fallbackProviderId={fallbackProviderId} />
        </div>
      ) : null}
    </>
  )
}

/** What was asked, on one line, with a way back to change it. */
export function AiFromLine({ label, text, onEdit }: { label: string; text: string; onEdit(): void }) {
  return (
    <p className="ai-draft__from">
      <MetaRow
        tone="muted"
        items={[
          <span key="text" className="ai-draft__from-text"><span>{label}</span> <span className="ai-draft__from-wish truncate">{text}</span></span>,
          <Button key="edit" variant="link" onClick={onEdit}>Edit</Button>
        ]}
      />
    </p>
  )
}

/** The wait for the model, announced politely; `from` repeats what it was asked. */
export function AiBusy({ from, children }: { from?: { label: string; text: string }; children: ReactNode }) {
  return (
    <div className="stack">
      {from ? <MetaRow tone="muted" items={[<span key="from" className="ai-draft__from-text"><span>{from.label}</span> <span className="ai-draft__from-wish truncate">{from.text}</span></span>]} /> : null}
      <BusyState size={64}>{children}</BusyState>
    </div>
  )
}

interface ListProps {
  steps: readonly Step[]
  picked: ReadonlySet<string>
  onToggle(id: string): void
  /** Accessible name of the list. */
  label: string
  /** What the row says besides the model's reason: skills, pauses, conditions. */
  facts?(step: Step, all: readonly Step[]): string[]
}

/** The steps a model proposed, each with a box, its kind and difficulty, its reason, and its prompt one click away. */
export function ProposalList({ steps, picked, onToggle, label, facts }: ListProps) {
  if (steps.length === 0) {
    return <EmptyState compact icon="list" title="No steps proposed" description="The model did not suggest any. Try again, or say more about what you want." />
  }
  return (
    <ul className="ai-draft__list" aria-label={label}>
      {steps.map((step) => {
        const full = step.prompt || step.steps?.map((s) => s.title).join(' → ') || ''
        const rowFacts = facts?.(step, steps) ?? []
        return (
          <li key={step.id} className="ai-draft__row">
            <Checkbox
              checked={picked.has(step.id)}
              onChange={() => onToggle(step.id)}
              label={
                <span className="ai-draft__title">
                  <strong>{step.title}</strong>
                  <KindBadge kind={step.kind} label={KIND_META[step.kind].label} />
                  {step.tier ? <Badge tone="info" title="Suggested difficulty: picks the model through the tier mapping">{tierOptionLabel(step.tier)}</Badge> : null}
                </span>
              }
              description={
                step.tierReason || rowFacts.length > 0 ? (
                  <>
                    {step.tierReason ? <span className="ai-draft__reason">{step.tierReason}</span> : null}
                    <span data-testid="proposed-step-facts"><MetaRow items={rowFacts} /></span>
                  </>
                ) : undefined
              }
            />
            {full ? (
              <Disclosure label="Prompt" className="ai-draft__prompt">
                <p className="ai-draft__text">{full}</p>
              </Disclosure>
            ) : null}
          </li>
        )
      })}
    </ul>
  )
}
