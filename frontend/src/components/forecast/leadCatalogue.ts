/**
 * The lead-classification lists (families, types, evidence, date bases, retire
 * reasons) come from the server so they are defined in one place. They are
 * loaded once per page and shared; `leadLabel` falls back to the raw code while
 * they load. Spec §27.
 */
// Used by: the filter bar, the Deals tab, the leads and intel screens and the opportunity editor.
// The lead classes (BR-34) are defined once on the server, and this is the browser's single copy.
import { useEffect, useState } from 'react'
import { api } from '../../api/client'
import type { ClassStats, LeadCatalogue, LeadType } from '../../types'

// One copy for the whole page. They are loaded once per page, so we download them once,
// keep them here (outside React) and tell every component that is waiting. 'inflight' makes sure
// that ten components asking at once cause only one request.
let cache: LeadCatalogue | null = null
let inflight: Promise<LeadCatalogue> | null = null
const listeners = new Set<(c: LeadCatalogue) => void>()

// Returns the saved copy, or fetches it. force = fetch again (used by reload).
function load(force = false): Promise<LeadCatalogue> {
  if (cache && !force) return Promise.resolve(cache)
  if (!inflight || force) {
    inflight = api.getLeadClasses().then(c => { cache = c; listeners.forEach(l => l(c)); return c }).finally(() => { inflight = null })
  }
  return inflight
}

/** The catalogue, or null while it loads. `reload` re-reads it (and the per-class history). */
// null while it loads, so callers must handle that. The listener is added before the first load so
// no component misses the answer, and 'alive' stops us setting state after unmount.
export function useLeadCatalogue(): { cat: LeadCatalogue | null; reload: () => void } {
  const [cat, setCat] = useState<LeadCatalogue | null>(cache)
  useEffect(() => {
    let alive = true
    const on = (c: LeadCatalogue) => { if (alive) setCat(c) }
    listeners.add(on)
    load().then(on).catch(() => undefined)
    return () => { alive = false; listeners.delete(on) }
  }, [])
  return { cat, reload: () => { void load(true).catch(() => undefined) } }
}

// Finds a lead type by its code and says which family it belongs to. null if unknown.
export function typeOf(cat: LeadCatalogue | null, code: string | null | undefined): (LeadType & { family: string }) | null {
  if (!cat || !code) return null
  for (const f of cat.families) { const t = f.types.find(x => x.code === code); if (t) return { ...t, family: f.code } }
  return null
}

// Looks for a code in the families and types first, then in the other lists (evidence, date basis, reasons).
function findLabel(c: LeadCatalogue, code: string): string | undefined {
  for (const f of c.families) {
    if (f.code === code) return f.label
    const t = f.types.find(x => x.code === code)
    if (t) return t.label
  }
  const lists: { code: string; label: string }[][] = [c.evidence, c.date_basis, c.retire_reasons, c.intel_impact]
  return lists.flat().find(x => x.code === code)?.label
}

/** Readable label for a type/family/evidence/date-basis/reason code. */
// Never fails: until the lists arrive, or for a code we don't know, the code itself is shown with underscores as spaces.
export function leadLabel(code: string | null | undefined): string {
  if (!code) return ''
  return (cache && findLabel(cache, code)) || code.replace(/_/g, ' ')
}

// Short names for the five evidence levels (BR-35), for places with little room.
export const EVIDENCE_SHORT: Record<string, string> = {
  confirmed_written: 'In writing', confirmed_verbal: 'Verbal', third_party: 'Third party', inference: 'Inferred', rumour: 'Rumour',
}

// The history of a lead type: how many were won or lost, used for the measured win share (BR-38).
export function statsFor(cat: LeadCatalogue | null, code: string | null | undefined): ClassStats | null {
  return (cat && code && cat.stats.types[code]) || null
}
