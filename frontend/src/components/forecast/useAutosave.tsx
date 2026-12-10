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
// Where it sits: OpportunityEditor and SolutionCard use it, so there is no Save button on a deal
// (BR-50). SaveStatus is the little line that says what is happening.
// Idea: we compare the form's value, as JSON, with what we believe is stored. If they differ the
// form is "dirty" and a timer saves it. Everything else here is about not saving twice, not saving
// out of order, and not saving in a loop when the server says no.
import { useCallback, useEffect, useRef, useState } from 'react'
import { useTheme } from '../../theme'
import { errText } from './forecastUi'

// idle: nothing to do. pending: has changes, timer running. saving: request in flight. saved: last
// save worked. error: last save failed.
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

// `save` is the call that stores the value. `canSave` can hold saving back (for example an override
// that still needs its reason). `delay` is 0.7 s by default, the same as the rule in BR-50.
export function useAutosave<V>({ value, save, canSave = true, delay = 700 }: {
  value: V
  save: (v: V) => Promise<void>
  canSave?: boolean
  delay?: number
}): Autosave<V> {
  // The form's value as text. Comparing text is a simple way to know whether anything really
  // changed.
  const json = JSON.stringify(value)
  const [stored, setStored] = useState(json)        // what is on the server, as far as this form knows
  const [state, setState] = useState<SaveState>('idle')
  const [error, setError] = useState<string | null>(null)
  const dirty = json !== stored
  // Refs below are only touched in effects and callbacks, never while rendering.
  // The newest value, save function and canSave, kept in a ref so the timer and the queued save
  // always use the latest ones without having to be set up again.
  const latest = useRef({ value, save, canSave })
  // Runs after every render to keep that ref current.
  useEffect(() => { latest.current = { value, save, canSave } })
  // Nothing is sent twice in a row: if the value is the one we last sent, we skip.
  const lastSent = useRef(json)                     // the last value sent (a value is never sent twice in a row)
  const failed = useRef<string | null>(null)        // the value whose save failed (not retried until it changes)
  // Saves are chained one after another, so a slow save can never finish after and overwrite a
  // newer one.
  const queue = useRef<Promise<void>>(Promise.resolve())

  // Adds one save to the end of the queue. When its turn comes it reads the newest value, skips if
  // nothing changed or saving is held back, and otherwise saves. A failure is kept as text and
  // shown, never thrown.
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
    // The timer: start it when there is something to save. If this exact value already failed we
    // don't try again until it changes, so a server that keeps saying no can't cause a loop. The
    // cleanup restarts the countdown on every keystroke.
    if (!dirty || !canSave || failed.current === json) return
    const id = setTimeout(() => void run(), delay)
    return () => clearTimeout(id)
  }, [json, dirty, canSave, delay, run])

  // Leaving the form with a change still waiting: store it.
  useEffect(() => () => { void run() }, [run])

  // For when the page re-reads the record after a save: tell us what is stored now, so that is not
  // mistaken for a new change.
  const accept = useCallback((v: V) => { const j = JSON.stringify(v); lastSent.current = j; failed.current = null; setStored(j) }, [])
  // "pending" is simply "has unsaved changes and nothing is happening right now".
  let shown: SaveState = state
  if (state !== 'saving' && state !== 'error' && dirty && canSave) shown = 'pending'
  return { state: shown, error, dirty, saveNow: run, accept }
}

/** The quiet status line that goes with an autosaving form. */
// A quiet status line. A hint (for example "needs a reason") wins while there are unsaved changes.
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
