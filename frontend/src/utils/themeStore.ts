/**
 * The chosen theme (dark / dusk / light), shared by RouteBuilder and RouteForecaster — and any other page of the suite — through one
 * localStorage key, so changing it in one is changing it in all. It is also picked up live by a page that is already open in another tab.
 */
import { useCallback, useEffect, useState } from 'react'
import type { ThemeMode } from '../theme'

export const THEME_KEY = 'rb.theme'
const NEXT: Record<ThemeMode, ThemeMode> = { dark: 'dusk', dusk: 'light', light: 'dark' }

function isMode(v: string | null): v is ThemeMode {
  return v === 'dark' || v === 'dusk' || v === 'light'
}

export function loadThemeMode(fallback: ThemeMode = 'dusk'): ThemeMode {
  try {
    const v = localStorage.getItem(THEME_KEY)
    if (isMode(v)) return v
  } catch { /* private mode */ }
  return fallback
}

/** The theme mode and a function that moves to the next one (dark → dusk → light → dark), remembering it for the other pages. */
export function useThemeMode(): [ThemeMode, () => void] {
  const [mode, setMode] = useState<ThemeMode>(loadThemeMode)
  useEffect(() => {
    const onStorage = (e: StorageEvent) => { if (e.key === THEME_KEY && isMode(e.newValue)) setMode(e.newValue) }
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }, [])
  const cycle = useCallback(() => {
    const next = NEXT[mode]
    setMode(next)
    try { localStorage.setItem(THEME_KEY, next) } catch { /* private mode */ }
  }, [mode])
  return [mode, cycle]
}
