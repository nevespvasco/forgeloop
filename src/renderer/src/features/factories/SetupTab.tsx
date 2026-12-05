import { useEffect, useRef, useState, type ReactNode } from 'react'
import { navigate, type SetupSection } from '@/lib/router'
import { prefersReducedMotion } from '@/lib/flip'
import { FactorySettings } from './FactorySettings'
import { FactorySkills } from './FactorySkills'
import { BasicsFields, ProjectSectionBody, StepsSectionBody, TaskSectionBody } from './FactorySections'
import type { FactoryDraft } from './useFactoryDraft'

/** Order matters: it is the order of the page, of the section list and of the new-factory wizard. */
const SECTIONS: readonly { id: SetupSection; label: string }[] = [
  { id: 'basics', label: 'Basics' },
  { id: 'project', label: 'Project' },
  { id: 'task', label: 'Task' },
  { id: 'steps', label: 'Steps' },
  { id: 'skills', label: 'Skills' },
  { id: 'safety', label: 'Safety and budget' }
]

const anchor = (id: SetupSection): string => `setup-${id}`

function Part({ id, title, hint, children }: { id: SetupSection; title?: string; hint?: string; children: ReactNode }) {
  return (
    <section id={anchor(id)} className="setup__part" aria-label={SECTIONS.find((s) => s.id === id)?.label}>
      {title ? (
        <header className="setup__head">
          <h2 className="setup__title">{title}</h2>
          {hint ? <p className="muted">{hint}</p> : null}
        </header>
      ) : null}
      {children}
    </section>
  )
}

/**
 * Everything about a factory on one page, in the order it is set up: the basics, the project, the task, the steps,
 * skills, and safety and budget. A section list keeps every part one click away.
 */
export function SetupTab({ draft, section }: { draft: FactoryDraft; section?: SetupSection }) {
  const { factory } = draft
  const scrollRef = useRef<HTMLDivElement>(null)
  const [active, setActive] = useState<SetupSection>(section ?? 'basics')
  const factoryId = factory?.id

  // A link (or the section list) names a section: bring it to the top.
  useEffect(() => {
    if (!section) return
    setActive(section)
    document.getElementById(anchor(section))?.scrollIntoView({ block: 'start', behavior: prefersReducedMotion() ? 'auto' : 'smooth' })
  }, [section])

  // The section list follows the scroll position.
  useEffect(() => {
    const root = scrollRef.current
    if (!root || typeof IntersectionObserver === 'undefined') return
    const visible = new Set<SetupSection>()
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const id = entry.target.id.replace(/^setup-/, '') as SetupSection
          if (entry.isIntersecting) visible.add(id)
          else visible.delete(id)
        }
        const first = SECTIONS.find((s) => visible.has(s.id))
        if (first) setActive(first.id)
      },
      { root, rootMargin: '0px 0px -65% 0px' }
    )
    for (const s of SECTIONS) {
      const el = document.getElementById(anchor(s.id))
      if (el) observer.observe(el)
    }
    return () => observer.disconnect()
  }, [factoryId])

  if (!factory || !factoryId) return null

  return (
    <div className="tab-scroll" ref={scrollRef}>
      <div className="setup">
        <nav className="setup__nav" aria-label="Setup sections">
          <ol>
            {SECTIONS.map((s) => (
              <li key={s.id}>
                <button
                  type="button"
                  className={`setup__nav-item${active === s.id ? ' is-active' : ''}`}
                  aria-current={active === s.id ? 'true' : undefined}
                  onClick={() => navigate({ page: 'factory', id: factoryId, tab: 'setup', section: s.id }, { replace: true })}
                >
                  {s.label}
                </button>
              </li>
            ))}
          </ol>
        </nav>

        <div className="setup__body">
          <Part id="basics" title="Basics" hint="What this factory is called and what it is for.">
            <section className="card design__meta" aria-label="Factory details">
              <BasicsFields draft={draft} />
            </section>
          </Part>
          <Part id="project" title="Project" hint="Where it works: the folder, the git setup, where a run works and which files the model sees.">
            <ProjectSectionBody draft={draft} />
          </Part>
          <Part id="task" title="Task" hint="What the task box asks for, and which models answer.">
            <TaskSectionBody draft={draft} />
          </Part>
          <Part id="steps" title="Steps" hint="What happens, in order.">
            <StepsSectionBody draft={draft} />
          </Part>
          <Part id="skills">
            <FactorySkills draft={draft} />
          </Part>
          <Part id="safety">
            <FactorySettings draft={draft} />
          </Part>
        </div>
      </div>
    </div>
  )
}
