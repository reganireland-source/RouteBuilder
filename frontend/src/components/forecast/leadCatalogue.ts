/**
 * The lead-classification lists (families, types, evidence, date bases, retire
 * reasons) come from the server so they are defined in one place. They are
 * loaded once per page and shared; `leadLabel` falls back to the raw code while
 * they load. Spec §27.
 */
import { useEffect, useState } from 'react'
import { api } from '../../api/client'
import type { ClassStats, LeadCatalogue, LeadType } from '../../types'

let cache: LeadCatalogue | null = null
let inflight: Promise<LeadCatalogue> | null = null
const listeners = new Set<(c: LeadCatalogue) => void>()

function load(force = false): Promise<LeadCatalogue> {
  if (cache && !force) return Promise.resolve(cache)
  if (!inflight || force) {
    inflight = api.getLeadClasses().then(c => { cache = c; listeners.forEach(l => l(c)); return c }).finally(() => { inflight = null })
  }
  return inflight
}

/** The catalogue, or null while it loads. `reload` re-reads it (and the per-class history). */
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

export function typeOf(cat: LeadCatalogue | null, code: string | null | undefined): (LeadType & { family: string }) | null {
  if (!cat || !code) return null
  for (const f of cat.families) { const t = f.types.find(x => x.code === code); if (t) return { ...t, family: f.code } }
  return null
}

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
export function leadLabel(code: string | null | undefined): string {
  if (!code) return ''
  return (cache && findLabel(cache, code)) || code.replace(/_/g, ' ')
}

export const EVIDENCE_SHORT: Record<string, string> = {
  confirmed_written: 'In writing', confirmed_verbal: 'Verbal', third_party: 'Third party', inference: 'Inferred', rumour: 'Rumour',
}

export function statsFor(cat: LeadCatalogue | null, code: string | null | undefined): ClassStats | null {
  return (cat && code && cat.stats.types[code]) || null
}
