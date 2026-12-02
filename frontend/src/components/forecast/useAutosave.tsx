/**
 * useAutosave — constant saving: a form saves ITSELF shortly after a field changes, so what is on
 * the screen is what is stored, and the weighted demand and the deal list follow at once.
 *
 *   • a change starts a short timer (a fast typist is not saved mid-word); the latest value is sent
 *   • saves are queued one at a time, so a slow save can never overwrite a newer one
 *   • a failed save is shown with the reason and tried again on the next change (or by "Retry"),
 *     never in a loop
 *   • leaving the form (opening another deal) saves any pending change first
 *   • `canSave` holds a save back while the form is mid-thought (e.g. an override with no reason yet)
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { useTheme } from '../../theme'
import { errText } from './forecastUi'

export type SaveState = 'idle' | 'pending' | 'saving' | 'saved' | 'error'

export interface Autosave<V> {
  state: SaveState
  error: string | null
  /** The form holds changes that are not stored yet. */
  dirty: boolean
  /** Save now (used by "Done", "Retry" and on leaving). Resolves when stored; rejects never (errors are shown). */
  saveNow: () => Promise<void>
  /** Tell it what is stored (after the page re-reads the record) so that is not treated as a change. */
  accept: (v: V) => void
}

export function useAutosave<V>({ value, save, canSave = true, delay = 700 }: {
  value: V
  save: (v: V) => Promise<void>
  canSave?: boolean
  delay?: number
}): Autosave<V> {
  const json = JSON.stringify(value)
  const [stored, setStored] = useState(json)        // what is on the server, as far as this form knows
  const [state, setState] = useState<SaveState>('idle')
  const [error, setError] = useState<string | null>(null)
  const dirty = json !== stored
  // Refs below are only touched in effects and callbacks, never while rendering.
  const latest = useRef({ value, save, canSave })
  useEffect(() => { latest.current = { value, save, canSave } })
  const lastSent = useRef(json)                     // the last value sent (a value is never sent twice in a row)
  const failed = useRef<string | null>(null)        // the value whose save failed (not retried until it changes)
  const queue = useRef<Promise<void>>(Promise.resolve())

  const run = useCallback((): Promise<void> => {
    queue.current = queue.current.then(async () => {
      const v = latest.current.value
      const j = JSON.stringify(v)
      if (j === lastSent.current || !latest.current.canSave) return
      setState('saving'); setError(null)
      try {
        await latest.current.save(v)
        lastSent.current = j; failed.current = null
        setStored(j); setState('saved')
      } catch (e) {
        failed.current = j; setError(errText(e)); setState('error')
      }
    })
    return queue.current
  }, [])

  useEffect(() => {
    if (!dirty || !canSave || failed.current === json) return
    const id = setTimeout(() => void run(), delay)
    return () => clearTimeout(id)
  }, [json, dirty, canSave, delay, run])

  // Leaving the form with a change still waiting: store it.
  useEffect(() => () => { void run() }, [run])

  const accept = useCallback((v: V) => { const j = JSON.stringify(v); lastSent.current = j; failed.current = null; setStored(j) }, [])
  // "pending" is simply "has unsaved changes and nothing is happening right now".
  let shown: SaveState = state
  if (state !== 'saving' && state !== 'error' && dirty && canSave) shown = 'pending'
  return { state: shown, error, dirty, saveNow: run, accept }
}

/** The quiet status line that goes with an autosaving form. */
export function SaveStatus({ auto, hint }: { auto: Pick<Autosave<never>, 'state' | 'error' | 'dirty' | 'saveNow'>; hint?: string | null }) {
  const t = useTheme()
  let text = ''
  let color: string = t.textFaint
  if (hint && auto.dirty) { text = hint; color = t.orange }
  else if (auto.state === 'saving') text = 'Saving…'
  else if (auto.state === 'pending') text = 'Unsaved changes — saving in a moment…'
  else if (auto.state === 'error') { text = `⚠ Not saved: ${auto.error ?? 'something went wrong'}`; color = t.red }
  else if (auto.state === 'saved') { text = '✓ All changes saved'; color = t.green }
  return (
    <span role="status" aria-live="polite" style={{ fontSize: 11.5, color, display: 'inline-flex', gap: 8, alignItems: 'center' }}>
      {text}
      {auto.state === 'error' && <button type="button" onClick={() => void auto.saveNow()} style={{ background: 'none', border: 'none', color: t.blue, cursor: 'pointer', fontSize: 11.5, padding: 0 }}>Retry</button>}
    </span>
  )
}
