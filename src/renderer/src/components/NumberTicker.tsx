import { NumberTicker as KitNumberTicker } from '@nevespvasco/dark-ui-kit'

/**
 * A number whose digits roll to the new value (the kit's ticker). `format` turns the number into text, so the same ticker serves
 * counts, tokens and money; the digits of that text are the ones that roll. Under reduced motion it just shows the value.
 */
export function NumberTicker({ value, format = (n) => String(n), className }: { value: number; format?: (n: number) => string; digits?: number; className?: string }) {
  return <KitNumberTicker value={value} format={format} duration={0.45} className={className ? `ticker ${className}` : 'ticker'} />
}
