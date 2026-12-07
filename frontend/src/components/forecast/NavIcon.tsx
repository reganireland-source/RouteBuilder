/** The navigation rail's icons — one drawn set (16px, 1.6 stroke, round caps) instead of emoji and symbols. */
const PATHS: Record<string, React.ReactNode> = {
  dashboard: <><rect x="2" y="2" width="5" height="5" rx="1" /><rect x="9" y="2" width="5" height="5" rx="1" /><rect x="2" y="9" width="5" height="5" rx="1" /><rect x="9" y="9" width="5" height="5" rx="1" /></>,
  map: <><path d="M1.5 3.5 5.5 2l5 2 4-1.5v10l-4 1.5-5-2-4 1.5z" /><path d="M5.5 2v10M10.5 4v10" /></>,
  analytics: <><path d="M2 2v12h12" /><path d="M5.5 11V8M8.5 11V5M11.5 11V7" /></>,
  deals: <path d="M2 4h12M2 8h12M2 12h8" />,
  queue: <><circle cx="8" cy="8" r="6" /><path d="m5.3 8.2 2 2 3.5-4" /></>,
  // Auto-enrichment: a gauge — a dial with its needle part-way round, the work in progress.
  enrichment: <><path d="M2.5 11.5a5.5 5.5 0 1 1 11 0" /><path d="M8 11.5 10.7 7.2" /><circle cx="8" cy="11.5" r="1" /></>,
  pipeline: <path d="M2 3h12l-4.5 5.5V13l-3-1.5V8.5z" />,
  linked: <><path d="M6.8 9.2a2.4 2.4 0 0 0 3.4 0l2.3-2.3a2.4 2.4 0 0 0-3.4-3.4l-.7.7" /><path d="M9.2 6.8a2.4 2.4 0 0 0-3.4 0L3.5 9.1a2.4 2.4 0 0 0 3.4 3.4l.7-.7" /></>,
  leads: <><circle cx="8" cy="8" r="1.4" /><path d="M4.6 4.6a4.8 4.8 0 0 0 0 6.8M11.4 4.6a4.8 4.8 0 0 1 0 6.8" /></>,
  sites: <><path d="M8 14s4.5-4 4.5-7.5a4.5 4.5 0 0 0-9 0C3.5 10 8 14 8 14z" /><circle cx="8" cy="6.5" r="1.5" /></>,
  // InfraDev NDA Cables: a cable run ending at a padlock — a confidential cable.
  nda: <><path d="M1.5 12.5c2.3 0 2.3-8.5 4.7-8.5" /><rect x="7.5" y="8" width="7" height="5.5" rx="1.2" /><path d="M9.3 8V6.6a1.7 1.7 0 0 1 3.4 0V8" /></>,
  cables: <><path d="M2 12c3 0 3-8 6-8s3 8 6 8" /><circle cx="2" cy="12" r="1" /><circle cx="14" cy="12" r="1" /></>,
  export: <><path d="M8 2.5V11M4.8 8 8 11.2 11.2 8" /><path d="M2.5 11.5v2h11v-2" /></>,
  import: <><path d="M8 11V2.5M4.8 5.5 8 2.3l3.2 3.2" /><path d="M2.5 10.5v3h11v-3" /></>,
  // Unmapped Node Codes: angle brackets round a dot — a code that points at nothing yet.
  codes: <><path d="M5.5 3 2.5 8l3 5M10.5 3l3 5-3 5" /><circle cx="8" cy="8" r="1" /></>,
  settings: <><path d="M2 4.5h7M12 4.5h2M2 11.5h2M7 11.5h7" /><circle cx="10.5" cy="4.5" r="1.5" /><circle cx="5.5" cy="11.5" r="1.5" /></>,
}

export function NavIcon({ id }: { id: string }) {
  return (
    <svg aria-hidden width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" style={{ flexShrink: 0 }}>
      {PATHS[id] ?? null}
    </svg>
  )
}
