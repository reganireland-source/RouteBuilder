/** Fetch hook shared by the Forecast tabs. */
// Where it sits: most Analytics and Dashboard panels use it for their one request. The pattern is
// always the same: pass a function that fetches, and the list of things it depends on. Pass `null`
// for the function to say "nothing to fetch right now".
import { useEffect, useState } from 'react'
import { errText } from './forecastUi'

/** Fetch whenever `deps` change. Results are tagged with the deps they were
 *  fetched for, so a slow earlier response never shows under newer filters;
 *  `loading` is simply "the latest result is for other deps". */
export function useFetch<V>(load: (() => Promise<V>) | null, deps: unknown[]): { data: V | null; error: string | null; loading: boolean } {
  // The deps as a string. An array of numbers, strings and booleans is a new object each render, a
  // string compares by value. Keep objects out of `deps`, or put their content in, otherwise this
  // won't see them change.
  const key = JSON.stringify(deps)
  // The answer is stored with the key it was fetched for. That is how we know whether what we hold
  // belongs to the current filters.
  const [res, setRes] = useState<{ key: string; data: V | null; error: string | null }>({ key: '', data: null, error: null })
  useEffect(() => {
    if (!load) return
    // If the deps change while a request is still out, its answer is thrown away when it comes
    // back.
    let alive = true
    load().then(data => { if (alive) setRes({ key, data, error: null }) })
      .catch(e => { if (alive) setRes({ key, data: null, error: errText(e) }) })
    return () => { alive = false }
    // `load` is a new function on every render, so it is left out on purpose. Only a change in
    // `deps` should fetch again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])
  // While the key has moved on and the new answer hasn't arrived, `loading` is true, and `data`
  // still holds the previous answer, so the panel can keep showing it. An error is only shown if it
  // belongs to the current key.
  return { data: res.data, error: res.key === key ? res.error : null, loading: !!load && res.key !== key }
}

