/**
 * useEnrichmentStatus — the Auto-enrichment page's data (GET /enrichment/status), kept fresh while a run is running.
 *
 * It reads once, and after every answer that shows a run in the "running" state it asks again shortly (a setTimeout started from
 * the answer, not from the effect body). A paused, finished or absent run stops the polling; `refresh()` (after Start, Pause,
 * Resume or Stop) reads again at once. A failed read keeps the last answer and, if a run was running, tries again after a pause.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { api } from '../../api/client'
import type { EnrichmentStatus } from '../../types'
import { errText } from './forecastUi'

export const POLL_MS = 2000
const RETRY_MS = 5000

interface Reading { data: EnrichmentStatus | null; error: string | null; /** When the data was read (ms), for elapsed time. */ at: number }

export function useEnrichmentStatus(enabled: boolean, onPending?: (n: number | null) => void) {
  const [res, setRes] = useState<Reading>({ data: null, error: null, at: 0 })
  const [version, setVersion] = useState(0)
  const wasRunning = useRef(false)
  const refresh = useCallback(() => setVersion(v => v + 1), [])

  useEffect(() => {
    if (!enabled) return
    let alive = true
    let timer: ReturnType<typeof setTimeout> | undefined
    const again = (ms: number) => { timer = setTimeout(refresh, ms) }
    api.getEnrichmentStatus().then(data => {
      if (!alive) return
      const running = data.run?.state === 'running'
      wasRunning.current = running
      setRes({ data, error: null, at: Date.now() })
      onPending?.(data.counts.pending)
      if (running) again(POLL_MS)
    }).catch(e => {
      if (!alive) return
      setRes(prev => ({ ...prev, error: errText(e) }))
      if (wasRunning.current) again(RETRY_MS)
    })
    return () => { alive = false; clearTimeout(timer) }
  }, [enabled, version, onPending, refresh])

  return { data: res.data, error: res.error, at: res.at, loading: enabled && res.data === null && res.error === null, refresh }
}
