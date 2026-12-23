import { useMemo } from 'react'
import type { Route, Step } from '@shared/domain'
import { DEFAULT_ROUTE_VISITS, MAX_ROUTE_VISITS, MAX_ROUTES, ROUTE_END, isBackRoute } from '@shared/route-helpers'
import { Button, IconButton } from '@/components/Button'
import { Field, NumberField, Select } from '@/components/Fields'
import { Callout } from '@/components/Callout'
import { conditionSources, gateChoiceSources, moveItem, siblingsOf, withoutKey } from '@/lib/steps'
import type { BodyProps } from './bodies'
import { ConditionFields, DEFAULT_CONDITION } from './ConditionFields'

/**
 * A route step (ADR-0144): ordered choices of the next step among its siblings, each always or only when a condition holds. Going back is
 * allowed a limited number of times; the engine fails the run past it.
 */
export function RouteStepBody({ step, rootSteps, issues, onChange }: BodyProps) {
  const { siblings } = useMemo(() => siblingsOf(rootSteps, step.id), [rootSteps, step.id])
  const sources = useMemo(() => conditionSources(rootSteps, step.id), [rootSteps, step.id])
  const gateSources = useMemo(() => gateChoiceSources(rootSteps, step.id), [rootSteps, step.id])
  const targets = siblings.filter((s) => s.id !== step.id)
  const routes = step.routes ?? []
  const goesBack = [...routes.map((r) => r.to), ...(step.otherwise ? [step.otherwise] : [])].some((to) => isBackRoute(step, to, siblings))
  const setRoutes = (next: Route[]): void => onChange({ ...step, routes: next })
  const setRoute = (index: number, route: Route): void => setRoutes(routes.map((r, i) => (i === index ? route : r)))
  const label = (id: string): string => (id === ROUTE_END ? 'The end' : (siblings.find((s) => s.id === id)?.title ?? `${id} (missing)`))
  const targetOptions = (current: string | undefined) => (
    <>
      {current && current !== ROUTE_END && !targets.some((t) => t.id === current) ? <option value={current}>{label(current)}</option> : null}
      {targets.map((t) => (
        <option key={t.id} value={t.id}>
          {t.title}{isBackRoute(step, t.id, siblings) ? ' (back)' : ''}
        </option>
      ))}
      <option value={ROUTE_END}>The end</option>
    </>
  )

  return (
    <div className="route-body">
      {issues.route ? <Callout tone="warning">{issues.route}</Callout> : null}
      {targets.length === 0 ? <p className="muted">Add steps next to this one to choose between them.</p> : null}
      <ol className="route-body__list" aria-label="Routes, checked in order">
        {routes.map((route, index) => (
          <li key={index} className="route-body__route">
            <div className="sentence">
              <Field label={index === 0 ? 'Go to' : 'Else go to'}>
                {(id) => (
                  <Select id={id} value={route.to} onChange={(e) => setRoute(index, { ...route, to: e.target.value })}>
                    {targetOptions(route.to)}
                  </Select>
                )}
              </Field>
              <Field label="When">
                {(id) => (
                  <Select id={id} value={route.when ? 'when' : 'always'} onChange={(e) => setRoute(index, e.target.value === 'when' ? { ...route, when: route.when ?? DEFAULT_CONDITION } : { to: route.to })}>
                    <option value="always">Always</option>
                    <option value="when">Only when…</option>
                  </Select>
                )}
              </Field>
              <span className="route-body__tools">
                <IconButton size="sm" icon="arrowUp" label={`Move route ${index + 1} up`} disabled={index === 0} onClick={() => setRoutes(moveItem(routes, index, index - 1))} />
                <IconButton size="sm" icon="arrowDown" label={`Move route ${index + 1} down`} disabled={index === routes.length - 1} onClick={() => setRoutes(moveItem(routes, index, index + 1))} />
                <IconButton size="sm" icon="trash" label={`Remove route ${index + 1}`} onClick={() => setRoutes(routes.filter((_, i) => i !== index))} />
              </span>
            </div>
            {route.when ? <ConditionFields when={route.when} sources={sources} gateSources={gateSources} onChange={(when) => setRoute(index, { ...route, when })} /> : null}
          </li>
        ))}
      </ol>
      <Button size="sm" icon="plus" disabled={routes.length >= MAX_ROUTES || targets.length === 0} onClick={() => setRoutes([...routes, { to: targets[0]?.id ?? ROUTE_END, when: DEFAULT_CONDITION }])}>
        Add a route
      </Button>
      <div className="sentence">
        <Field label="When no route is taken" hint="Checked in order: the first that holds wins.">
          {(id) => (
            <Select id={id} value={step.otherwise ?? ''} onChange={(e) => onChange(e.target.value ? { ...step, otherwise: e.target.value } : withoutKey(step, 'otherwise'))}>
              <option value="">Go on to the next step</option>
              {targetOptions(step.otherwise)}
            </Select>
          )}
        </Field>
        {goesBack ? (
          <Field label="Times it may send the run back" hint="Past it the run stops as failed, so it cannot go round for ever.">
            {(id) => (
              <NumberField id={id} min={1} max={MAX_ROUTE_VISITS} value={step.maxVisits ?? DEFAULT_ROUTE_VISITS} onCommit={(maxVisits) => onChange({ ...step, maxVisits })} />
            )}
          </Field>
        ) : null}
      </div>
    </div>
  )
}
