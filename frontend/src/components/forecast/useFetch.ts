/** Fetch hook shared by the Forecast tabs. */
import { useEffect, useState } from 'react'
import { errText } from './forecastUi'

/** Fetch whenever `deps` change. Results are tagged with the deps they were
 *  fetched for, so a slow earlier response never shows under newer filters;
 *  `loading` is simply "the latest result is for other deps". */
export function useFetch<V>(load: (() => Promise<V>) | null, deps: unknown[]): { data: V | null; error: string | null; loading: boolean } {
  const key = JSON.stringify(deps)
  const [res, setRes] = useState<{ key: string; data: V | null; error: string | null }>({ key: '', data: null, error: null })
  useEffect(() => {
    if (!load) return
    let alive = true
    load().then(data => { if (alive) setRes({ key, data, error: null }) })
      .catch(e => { if (alive) setRes({ key, data: null, error: errText(e) }) })
    return () => { alive = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])
  return { data: res.data, error: res.key === key ? res.error : null, loading: !!load && res.key !== key }
}

