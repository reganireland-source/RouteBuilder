/**
 * useEnrichmentStatus — the Auto-enrichment page's data (GET /enrichment/status), kept fresh while a run is running.
 *
 * It reads once, and after every answer that shows a run in the "running" state it asks again shortly (a setTimeout started from
 * the answer, not from the effect body). A paused, finished or absent run stops the polling; `refresh()` (after Start, Pause,
 * Resume or Stop) reads again at once. A failed read keeps the last answer and, if a run was running, tries again after a pause.
 */
// Where it sits: EnrichmentStatusTab uses it to show the auto-enrichment run (BR-82). `enabled` is
// false for people who may not see the page. `onPending` tells the shell how many deals are
// waiting, which drives the count on the menu.
import { useCallback, useEffect, useRef, useState } from 'react'
import { api } from '../../api/client'
import type { EnrichmentStatus } from '../../types'
import { errText } from './forecastUi'

// How often to ask while a run is running, and how long to wait before retrying after a failed
// read.
export const POLL_MS = 2000
const RETRY_MS = 5000

interface Reading { data: EnrichmentStatus | null; error: string | null; /** When the data was read (ms), for elapsed time. */ at: number }

export function useEnrichmentStatus(enabled: boolean, onPending?: (n: number | null) => void) {
  const [res, setRes] = useState<Reading>({ data: null, error: null, at: 0 })
  // Bumping this number is how we ask the effect below to read again.
  const [version, setVersion] = useState(0)
  // Remembers whether the last good answer said a run was running, so a failed read during a run is
  // retried rather than giving up.
  const wasRunning = useRef(false)
  const refresh = useCallback(() => setVersion(v => v + 1), [])

  useEffect(() => {
    if (!enabled) return
    let alive = true
    let timer: ReturnType<typeof setTimeout> | undefined
    // The next read is just a bump of `version` after a delay. We start it from the answer we got,
    // so we only keep polling while a run is still going.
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
    // On the way out, ignore any answer still in flight and cancel the pending timer.
    return () => { alive = false; clearTimeout(timer) }
  }, [enabled, version, onPending, refresh])

  // `loading` is only the very first read. After that we keep showing the last answer while a newer
  // one is on its way.
  return { data: res.data, error: res.error, at: res.at, loading: enabled && res.data === null && res.error === null, refresh }
}
