/**
 * useDraftSync — keeps the wizard's draft stored on the server.
 *
 * The draft is created on the first change (an untouched blank wizard stores nothing) and updated after a short pause,
 * and at once on `flush()` (a step change, Save draft, Publish). Saves run one at a time, so a slow save never lands
 * over a newer one. `stop()` ends syncing for good (after a publish or a discard) so nothing re-creates the draft.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { api } from '../../api/client'
import type { WizardDoc, WizardStepId } from '../../types'
import { errText } from '../forecast/forecastUi'

export type SyncState = 'idle' | 'saving' | 'saved' | 'error'

export interface DraftSync {
  state: SyncState
  error: string | null
  savedAt: Date | null
  /** The server's id for this draft once one exists. */
  draftId: string | null
  /** Store now. Resolves to the draft id, or null when it could not be stored. */
  flush: () => Promise<string | null>
  /** Stop syncing and delete the stored draft (Discard). */
  discard: () => Promise<void>
  /** Stop syncing (the draft is already gone, e.g. published). */
  stop: () => void
}

export function useDraftSync(initial: { draftId: string | null; doc: WizardDoc; step: WizardStepId }, doc: WizardDoc, step: WizardStepId, delay = 900): DraftSync {
  const json = JSON.stringify({ doc, step })
  const [state, setState] = useState<SyncState>(initial.draftId ? 'saved' : 'idle')
  const [error, setError] = useState<string | null>(null)
  const [savedAt, setSavedAt] = useState<Date | null>(null)
  const [draftId, setDraftId] = useState<string | null>(initial.draftId)
  const idRef = useRef(initial.draftId)
  const [stored, setStored] = useState(json)          // what the server holds, as far as we know (state for rendering, ref for the saver)
  const storedRef = useRef(json)
  const latest = useRef({ doc, step, json })
  const live = useRef(true)
  const queue = useRef<Promise<unknown>>(Promise.resolve())
  useEffect(() => { latest.current = { doc, step, json } })

  const flush = useCallback((): Promise<string | null> => {
    const job = queue.current.then(async () => {
      if (!live.current) return idRef.current
      const cur = latest.current
      if (cur.json === storedRef.current) return idRef.current
      setState('saving'); setError(null)
      try {
        if (idRef.current) await api.saveCableDraft(idRef.current, cur.doc, cur.step)
        else { const d = await api.createCableDraft(cur.doc, cur.step); idRef.current = d.id; setDraftId(d.id) }
        storedRef.current = cur.json; setStored(cur.json)
        setSavedAt(new Date()); setState('saved')
        return idRef.current
      } catch (e) {
        setError(errText(e)); setState('error')
        return null
      }
    })
    queue.current = job
    return job
  }, [])

  const dirty = json !== stored
  useEffect(() => {
    if (!dirty || !live.current) return
    const timer = setTimeout(() => void flush(), delay)
    return () => clearTimeout(timer)
  }, [json, dirty, delay, flush])
  // A step change stores the draft at once (not after the pause); the first render is not a change.
  const firstRun = useRef(true)
  useEffect(() => {
    if (firstRun.current) { firstRun.current = false; return }
    void flush()
  }, [step, flush])
  // Leaving with a change not yet stored: store it.
  useEffect(() => () => { void flush() }, [flush])

  const stop = useCallback(() => { live.current = false }, [])
  const discard = useCallback(async () => {
    live.current = false
    await queue.current
    const id = idRef.current
    if (id) await api.deleteCableDraft(id)
    idRef.current = null
    setDraftId(null)
  }, [])
  return { state, error, savedAt, draftId, flush, discard, stop }
}
