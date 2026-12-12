/**
 * Orders two strings by their UTF-16 code units, the order `Array.prototype.sort` uses with no compare function.
 * Unlike `localeCompare` it is the same on every machine, so lists shown to the user and text sent to a model do not
 * change order with the system language.
 */
export function compareCodeUnits(a: string, b: string): number {
  if (a < b) return -1
  return a > b ? 1 : 0
}
