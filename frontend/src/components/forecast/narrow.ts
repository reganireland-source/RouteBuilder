/**
 * "Narrow" layout for the forecast screens: true on a phone, and also whenever the
 * screens are inside RouteForecaster's side panel (narrower than the old full-screen
 * popup), so tables fall back to cards and grids stack.
 */
// Used by: most pages of RouteForecaster, to decide between a table and cards.
import { createContext, useContext } from 'react'
import { PHONE_PX, useMaxWidth } from '../fullViewChrome'

// Set to true by the side panel, which is narrow even on a wide screen.
export const NarrowContext = createContext(false)

// True if the screen is a phone or the panel says it is narrow. Screens use this to switch tables to cards.
export function useNarrow(): boolean {
  const phone = useMaxWidth(PHONE_PX)
  const inPanel = useContext(NarrowContext)
  return phone || inPanel
}
