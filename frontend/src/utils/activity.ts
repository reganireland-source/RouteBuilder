/**
 * activity — "is the app waiting on the server?", in one place.
 *
 * Every request in api/client.ts goes through trackedFetch(), which counts requests that are still
 * out. useBusy() turns that count into a yes/no the screen can show, so any slow action (a slice, a
 * search, a save, an import) gets the same "working" signal without each button wiring its own.
 */
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'

// How many requests are out right now. The snapshot React reads is just this number.
let inFlight = 0
const listeners = new Set<() => void>()
const subscribe = (cb: () => void) => { listeners.add(cb); return () => { listeners.delete(cb) } }
const snapshot = () => inFlight
function bump(by: number) {
  inFlight += by
  listeners.forEach(cb => cb())
}

/** Same as fetch(), but counted while it is waiting for the server. */
export function trackedFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  bump(1)
  return fetch(input, init).finally(() => bump(-1))
}

// A fast request should not flash the indicator, so it only appears after SHOW_AFTER ms. Once it
// is up it stays at least STAY_FOR ms, otherwise a request that ends just after it appears would
// make it blink.
const SHOW_AFTER = 350
const STAY_FOR = 500

/** True while requests have been out for a noticeable time. Safe to call from several components. */
export function useBusy(): boolean {
  const count = useSyncExternalStore(subscribe, snapshot, snapshot)
  const [shown, setShown] = useState(false)
  const since = useRef(0)                      // when the indicator came up
  useEffect(() => {
    if (count > 0) {
      const id = setTimeout(() => { since.current = Date.now(); setShown(true) }, SHOW_AFTER)
      return () => clearTimeout(id)
    }
    // Nothing is out any more. Hide it, but not before it has been up for STAY_FOR.
    const wait = Math.max(0, STAY_FOR - (Date.now() - since.current))
    const id = setTimeout(() => setShown(false), wait)
    return () => clearTimeout(id)
  }, [count > 0])                              // eslint-disable-line react-hooks/exhaustive-deps
  return shown
}
