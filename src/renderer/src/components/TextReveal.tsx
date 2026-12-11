import { TextReveal as KitTextReveal } from '@nevespvasco/dark-ui-kit'

/**
 * Short text that arrives word by word (the kit's reveal). For headings that appear once (an empty state), never for model
 * output.
 */
export function TextReveal({ text, className }: { text: string; className?: string }) {
  return <KitTextReveal text={text} as="span" {...(className ? { className } : {})} />
}
