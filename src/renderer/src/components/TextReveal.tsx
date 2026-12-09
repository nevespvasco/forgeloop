import type { CSSProperties } from 'react'

/**
 * Short text that arrives word by word. For headings that appear once (an empty state), never for model output. The whole
 * text is the accessible name and the animated words are hidden from assistive technology, so it is read once, whole.
 */
export function TextReveal({ text, className }: { text: string; className?: string }) {
  const words = text.split(/\s+/).filter(Boolean)
  return (
    <span className={className ? `text-reveal ${className}` : 'text-reveal'} aria-label={text}>
      {words.map((word, i) => (
        <span key={`${word}-${i}`} className="text-reveal__word" aria-hidden="true" style={{ ['--i' as string]: i } as CSSProperties}>
          {word}
          {i < words.length - 1 ? ' ' : ''}
        </span>
      ))}
    </span>
  )
}
