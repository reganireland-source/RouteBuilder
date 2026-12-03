/**
 * "Narrow" layout for the forecast screens: true on a phone, and also whenever the
 * screens are inside RouteForecaster's side panel (narrower than the old full-screen
 * popup), so tables fall back to cards and grids stack.
 */
import { createContext, useContext } from 'react'
import { PHONE_PX, useMaxWidth } from '../fullViewChrome'

export const NarrowContext = createContext(false)

export function useNarrow(): boolean {
  const phone = useMaxWidth(PHONE_PX)
  const inPanel = useContext(NarrowContext)
  return phone || inPanel
}
