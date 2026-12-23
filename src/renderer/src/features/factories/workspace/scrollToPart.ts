/** Brings a part of a tab to its top. Only the tab scrolls: `scrollIntoView` would move the whole window with it. */
export function scrollToPart(id: string): void {
  const part = document.getElementById(id)
  const tab = part?.closest('.page__body, .pane__scroll')
  if (part && tab) tab.scrollTop += part.getBoundingClientRect().top - tab.getBoundingClientRect().top - 16
}
