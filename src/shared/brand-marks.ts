/**
 * The paths of the two apps' marks at small sizes (the full artwork is build/icon.svg and build/autopilot/icon.svg), in the
 * 38 30 180 180 view box. Both renderers draw from these, so a mark changes in one place. Colours are fixed brand colours,
 * not theme tokens: Autopilot's own theme has a different accent, and the mark of the other app must look like that app.
 */
export const MARK_VIEW_BOX = '38 30 180 180'

export const AUTOPILOT_MARK = {
  ring: 'M142.97 57.57 A72 72 0 1 1 94.2 64.43',
  head: 'M80.4 48.6 L117.5 53.2 L97.3 84.6 Z',
  needle: 'M128 86 L156 160 L128 144 L100 160 Z',
  ringColor: '#2fd0b0',
  needleColor: '#a6f7e2'
} as const

export const FORGELOOP_MARK = {
  ring: 'M174.28 72.85 A72 72 0 1 1 115.50 57.09',
  head: 'M110.37 36.67 L135.2 53.6 L117.67 78.03 Z',
  spark: 'M128 88 C131.5 116 140 124.5 168 128 C140 131.5 131.5 140 128 168 C124.5 140 116 131.5 88 128 C116 124.5 124.5 116 128 88 Z',
  ringColor: '#f08a46',
  sparkColor: '#ffb27a',
  gateColor: '#f4f1ec'
} as const
