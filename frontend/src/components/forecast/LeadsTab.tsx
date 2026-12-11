/**
 * LeadsTab — manual (non-CRM) entries by what is driving them (spec §27).
 *
 *   Signals       open demand signals by driver family, type, evidence and date
 *                 certainty; the watchlist (visible, not in the firm forecast);
 *                 stale signals nobody has touched; and how each kind of signal
 *                 has actually turned out (reached the CRM, won) — with a plain
 *                 caution until a class has enough history to mean anything
 *   Market intel  competitor, cable, ecosystem and rule-change knowledge
 *   Classes       the reference: every driver, what it means, its typical range
 *
 * Signals, intel and classes are RouteBuilder's own, kept permanently. The CRM
 * is never changed by any of it.
 */
// Where this sits: the Leads page of RouteForecaster. It is three views behind a tab strip: Signals
// (the analytics, below), Market intel (IntelPanel), and Classes (a reference list). A "signal" is
// a manual entry made before the deal is in the CRM, stored as a pre-opportunity (BR-34 to BR-41).
// The classification lists come from the server through useLeadCatalogue, so there is one
// definition.
// The idea to hold on to: a signal has a class (what is driving it), evidence (how sure we are it
// is real) and a date basis (how sure we are of the timing), and these are separate from the
// probability, which a person always sets by hand (BR-38). Weak or rumour signals sit on the
// watchlist: visible, but out of the firm forecast (BR-36).
import { Kpi } from './Kpi'
import { useState } from 'react'
import { api } from '../../api/client'
import type { DealFilters, ForecastViewer, LeadAnalytics } from '../../types'
import { useTheme } from '../../theme'
import { useNarrow } from './narrow'
import { scrollerStyle } from '../fullViewChrome'
import { RankBar } from './charts'
import { IntelPanel } from './IntelPanel'
import { LeadBadges } from './LeadFields'
import { SliceBar } from './SliceBar'
import { EMPTY_FILTERS, dealQuery, fmtDemand, pct, plural } from './forecastUi'
import { leadLabel, useLeadCatalogue } from './leadCatalogue'
import { useFetch } from './useFetch'
import { Hint } from './Hint'

type T = ReturnType<typeof useTheme>
// The three views behind the tab strip.
type View = 'signals' | 'intel' | 'classes'

// What each view is. It sits behind a hint beside the tab strip.
const VIEW_INTRO: Record<View, string> = {
  signals: 'Manual entries are the demand you know about before it is in the CRM. Each is classified by what is driving it and how sure we are it is real. Weak and rumour-grade ones sit on the watchlist: visible here, left out of the firm forecast. RouteBuilder keeps them permanently.',
  intel: "Market intel is what you know that is not yet a deal with a quantity: a competitor's move, a cable forming, a data-centre opening, a rule change. It appears beside deals for the same customer, city or Target Site, and can raise a demand signal. Never counted in the forecast on its own. RouteBuilder keeps it permanently.",
  classes: 'A B2B infrastructure sale takes 12–36 months, and most demand is visible long before it is in the CRM. An entry made by hand says what is driving it (below), how sure we are it is real, and when, with a decision date and a need-by date that each say how certain they are. The probability is always yours; the typical range is a guide. Intel-only kinds are market knowledge and do not carry a probability.',
}

// Just the tab strip and whichever view is chosen. `onOpenDeal` is passed down so a stale signal,
// or one raised from intel, can open its deal page.
export function LeadsTab({ viewer, onShowDeals, onOpenDeal }: {
  viewer: ForecastViewer
  onShowDeals: (f: DealFilters) => void
  onOpenDeal: (id: string) => void
}) {
  const t = useTheme()
  const phone = useNarrow()
  const { cat } = useLeadCatalogue()
  const [view, setView] = useState<View>('signals')
  const views: [View, string][] = [['signals', 'Signals'], ['intel', 'Market intel'], ['classes', 'What the classes mean']]
  return (
    <div style={scrollerStyle(phone)}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <div role="tablist" aria-label="Leads and intel" style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {views.map(([id, label]) => (
              <button key={id} type="button" role="tab" aria-selected={view === id} onClick={() => setView(id)}
                style={{ padding: '5px 12px', borderRadius: 16, fontSize: 12, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit',
                  border: `1px solid ${view === id ? t.blue : t.border}`, background: view === id ? t.blue + '22' : 'transparent', color: view === id ? t.blue : t.textMuted }}>
                {label}
              </button>
            ))}
          </div>
          <Hint text={VIEW_INTRO[view]} />
        </div>
        {view === 'signals' && <Signals t={t} viewer={viewer} onShowDeals={onShowDeals} onOpenDeal={onOpenDeal} />}
        {view === 'intel' && <IntelPanel cat={cat} viewer={viewer} onSpawned={onOpenDeal} />}
        {view === 'classes' && <Classes t={t} />}
      </div>
    </div>
  )
}

// ── Signals ──────────────────────────────────────────────────────────────────

function Card(p: { t: T; label: string; value: string; sub?: React.ReactNode; tone?: string }) { return <Kpi {...p} /> }

// A titled block with an optional hint behind an icon beside the title, used all over this page.
function Section({ t, title, hint, children }: { t: T; title: string; hint?: string; children: React.ReactNode }) {
  return (
    <section style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, fontWeight: 700, color: t.textFaint, textTransform: 'uppercase', letterSpacing: '0.06em' }}>{title}{hint && <Hint text={hint} />}</div>
      {children}
    </section>
  )
}

// The analytics view. One request (lead analytics) for the slice chosen in the slice bar, then
// tiles, bars by family, evidence and date certainty, the stale list and the conversion table.
// Scope is forced to 'all' so it covers everyone's signals. `open()` sends the user to the Deals
// page already filtered to open pre-opportunities, plus whatever was clicked.
function Signals({ t, viewer, onShowDeals, onOpenDeal }: { t: T; viewer: ForecastViewer; onShowDeals: (f: DealFilters) => void; onOpenDeal: (id: string) => void }) {
  const seesAll = viewer.roles.includes('forecasting') || viewer.roles.includes('infradev_nda')
  const [slice, setSlice] = useState<DealFilters>(EMPTY_FILTERS)
  const key = JSON.stringify(slice)
  const { data, error, loading } = useFetch<LeadAnalytics>(() => api.getLeadAnalytics(dealQuery({ ...slice, scope: 'all' })), [key])
  // Signals are pre-opportunities, so every link from here adds source = pre-opportunity and status
  // = open.
  const open = (patch: Partial<DealFilters>) => onShowDeals({ ...slice, source: ['pre_opportunity'], status: ['open'], ...patch })
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <SliceBar t={t} slice={slice} onChange={p => setSlice(prev => ({ ...prev, ...p }))} people={seesAll} onShow={() => open({})} />
      {error && <div style={{ fontSize: 12, color: t.red }}>⚠ {error}</div>}
      {!data && !error && <div style={{ fontSize: 12.5, color: t.textFaint }}>Loading…</div>}
      {data && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16, opacity: loading ? 0.6 : 1 }}>
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
            <Card t={t} label="Open signals" value={data.open_signals.toLocaleString()}
              sub={data.unclassified ? <>{plural(data.unclassified, 'signal')} not classified yet</> : 'all classified'} />
            <Card t={t} label="On the watchlist" value={data.watchlist.deals.toLocaleString()} tone={t.textFaint}
              sub={<>{fmtDemand(data.watchlist.gbps, data.watchlist.fp)} not in the firm forecast
                {data.watchlist.deals > 0 && <><br /><button type="button" onClick={() => open({ watchlist: 'yes' })} style={linkBtn(t)}>Show these deals</button></>}</>} />
            <Card t={t} label={`Stale (${data.stale_days}+ days untouched)`} value={data.stale.deals.toLocaleString()} tone={t.orange}
              sub={data.stale.deals > 0 ? <button type="button" onClick={() => open({ stale: 'yes' })} style={linkBtn(t)}>Show these deals</button> : 'nothing waiting for a look'} />
            <Card t={t} label="Dates we should not trust" value={data.untrusted_dates.deals.toLocaleString()} tone={t.orange}
              sub={<>placeholder or estimate · {fmtDemand(data.untrusted_dates.gbps, data.untrusted_dates.fp)}</>} />
          </div>

          <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', alignItems: 'flex-start' }}>
            <div style={{ flex: '2 1 380px', minWidth: 0 }}>
              <Section t={t} title="By what is driving it" hint="Open signals by driver family. Click to list them.">
                <div style={{ border: `1px solid ${t.border}`, borderRadius: 8, background: t.bgCard }}>
                  {data.families.length === 0 && <div style={{ padding: 10, fontSize: 12, color: t.textFaint }}>No open signals in this slice.</div>}
                  {data.families.map(f => (
                    <RankBar key={f.code} t={t} label={f.code === 'none' ? 'Not classified' : f.label} value={`${f.deals} · ${fmtDemand(f.gbps, f.fp)}`}
                      sub={f.watchlist ? `${f.watchlist} on watchlist` : undefined} share={data.open_signals ? f.deals / data.open_signals : 0} color={t.blue}
                      onClick={() => open(f.code === 'none' ? {} : { leadFamily: [f.code] })} />
                  ))}
                </div>
              </Section>
            </div>
            <div style={{ flex: '1 1 260px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 16 }}>
              <Section t={t} title="How sure are we it is real" hint="Evidence is separate from probability.">
                <div style={{ border: `1px solid ${t.border}`, borderRadius: 8, background: t.bgCard }}>
                  {data.evidence.filter(e => e.deals > 0 || e.code !== 'none').map(e => (
                    <RankBar key={e.code} t={t} label={e.label} value={`${e.deals}`} sub={e.deals ? fmtDemand(e.gbps, e.fp) : undefined}
                      share={data.open_signals ? e.deals / data.open_signals : 0} color={e.code === 'rumour' || e.code === 'inference' ? t.orange : t.blue}
                      onClick={e.code === 'none' ? undefined : () => open({ evidence: [e.code] })} />
                  ))}
                </div>
              </Section>
              <Section t={t} title="How certain are the dates" hint="Timing drives the quarter a signal lands in.">
                <div style={{ border: `1px solid ${t.border}`, borderRadius: 8, background: t.bgCard }}>
                  {data.date_basis.filter(b => b.deals > 0 || b.code !== 'none').map(b => (
                    <RankBar key={b.code} t={t} label={b.label} value={`${b.deals}`} share={data.open_signals ? b.deals / data.open_signals : 0}
                      color={b.code === 'placeholder' || b.code === 'estimate' ? t.orange : t.blue} />
                  ))}
                </div>
              </Section>
            </div>
          </div>

          {data.stale.items.length > 0 && (
            <Section t={t} title={`Stale signals (${data.stale.deals})`} hint={`Nobody has touched these for ${data.stale_days}+ days. Confirm, update the date, or close them out with a reason.`}>
              <div style={{ border: `1px solid ${t.border}`, borderRadius: 8, background: t.bgCard }}>
                {data.stale.items.map(d => (
                  <button key={d.id} type="button" onClick={() => onOpenDeal(d.id)}
                    style={{ display: 'flex', gap: 10, alignItems: 'baseline', flexWrap: 'wrap', width: '100%', textAlign: 'left', padding: '7px 10px', background: 'none', border: 'none', borderBottom: `1px solid ${t.border}`, cursor: 'pointer', fontFamily: 'inherit', color: t.text }}>
                    <b style={{ fontSize: 12.5 }}>{d.name}</b>
                    <LeadBadges t={t} type={d.lead_type} evidence={d.evidence} compact />
                    <span style={{ fontSize: 11.5, color: t.textMuted }}>{d.customer ?? ''}</span>
                    <span style={{ fontSize: 11.5, color: t.orange, marginLeft: 'auto' }}>{d.days_idle} days idle</span>
                  </button>
                ))}
              </div>
            </Section>
          )}

          <Conversion t={t} data={data} />
        </div>
      )}
    </div>
  )
}

function linkBtn(t: T): React.CSSProperties {
  return { background: 'none', border: 'none', color: t.blue, padding: '4px 0', cursor: 'pointer', fontSize: 12, fontFamily: 'inherit' }
}

// ── Conversion ───────────────────────────────────────────────────────────────

/** How each kind of signal has actually turned out. Small samples are flagged, not hidden. */
// How each kind of signal has turned out so far. Families get a shaded row, with their types
// indented under them. 'Decided' means it was won or lost, or was retired or lost without ever
// becoming a deal. Below `min_sample` decided signals (5 by default, BR-38) a row is marked 'few',
// because a rate from two or three cases would mislead. Small samples are shown, not hidden.
function Conversion({ t, data }: { t: T; data: LeadAnalytics }) {
  const { cat } = useLeadCatalogue()
  const min = data.conversion.min_sample
  const rows = (cat?.families ?? []).flatMap(f => {
    const fam = data.conversion.families[f.code]
    const types = f.types.map(x => ({ code: x.code, label: x.label, st: data.conversion.types[x.code] })).filter(r => r.st && r.st.signals > 0)
    return fam && fam.signals > 0 ? [{ code: f.code, label: f.label, st: fam, family: true }, ...types.map(r => ({ ...r, family: false }))] : []
  })
  const cell = (v: number | null) => (v == null ? <span style={{ color: t.textFaint }}>—</span> : pct(v))
  const th: React.CSSProperties = { textAlign: 'right', padding: '4px 8px', fontSize: 11, color: t.textFaint, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.04em', borderBottom: `1px solid ${t.border}`, whiteSpace: 'nowrap' }
  return (
    <Section t={t} title="How signals of each kind have turned out"
      hint={`Of the signals that have been decided (reached the CRM and been won or lost, or retired or lost without becoming a deal). Fewer than ${min} decided signals is too few to mean much — those rows are marked few and are not offered as probability guidance.`}>
      {rows.length === 0 ? <div style={{ fontSize: 12, color: t.textFaint }}>No history yet: nothing classified has been decided.</div> : (
        <div style={{ border: `1px solid ${t.border}`, borderRadius: 8, background: t.bgCard, overflowX: 'auto' }}>
          <table style={{ borderCollapse: 'collapse', width: '100%', minWidth: 640, fontSize: 12, color: t.text }}>
            <thead>
              <tr><th style={{ ...th, textAlign: 'left' }}>Kind of signal</th><th style={th}>Signals</th><th style={th}>Still open</th><th style={th}>Decided</th>
                <th style={th}>Reached the CRM</th><th style={th}>Won</th><th style={th}>Days to reach CRM</th><th style={th}>Top reason it ended</th></tr>
            </thead>
            <tbody>
              {rows.map(r => {
                // The most common reason a signal ended. 'absorbed_into_crm' is left out: that is a
                // signal that became a CRM deal (a merge), which is already in the 'Reached the
                // CRM' column, not a reason it ended badly.
                const top = Object.entries(r.st.reasons).filter(([k]) => k !== 'absorbed_into_crm').sort((a, b) => b[1] - a[1])[0]
                const few = r.st.resolved < min
                return (
                  <tr key={r.code} style={{ background: r.family ? t.bgDeep : 'transparent' }}>
                    <td style={{ padding: '5px 8px', fontWeight: r.family ? 800 : 500, paddingLeft: r.family ? 8 : 22 }}>{r.label}</td>
                    <td style={{ padding: '5px 8px', textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{r.st.signals}</td>
                    <td style={{ padding: '5px 8px', textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{r.st.open}</td>
                    <td style={{ padding: '5px 8px', textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{r.st.resolved}{few && <span title={`Fewer than ${min} decided`} style={{ color: t.orange, marginLeft: 4, fontSize: 11 }}>few</span>}</td>
                    <td style={{ padding: '5px 8px', textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{cell(r.st.conversion_rate)}</td>
                    <td style={{ padding: '5px 8px', textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{cell(r.st.win_rate)}</td>
                    <td style={{ padding: '5px 8px', textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{r.st.avg_days_to_convert != null ? Math.round(r.st.avg_days_to_convert) : <span style={{ color: t.textFaint }}>—</span>}</td>
                    <td style={{ padding: '5px 8px', textAlign: 'right', color: t.textMuted }}>{top ? `${leadLabel(top[0])} (${top[1]})` : '—'}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </Section>
  )
}

// ── Classes ──────────────────────────────────────────────────────────────────

// The reference page: every family and type with what it means, its typical probability range and
// whether it starts on the watchlist. All of it is read from the catalogue, nothing is typed in
// here.
function Classes({ t }: { t: T }) {
  const { cat } = useLeadCatalogue()
  if (!cat) return <div style={{ fontSize: 12.5, color: t.textFaint }}>Loading…</div>
  const th: React.CSSProperties = { textAlign: 'left', padding: '4px 8px', fontSize: 11, color: t.textFaint, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.04em', borderBottom: `1px solid ${t.border}` }
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      {cat.families.map(f => (
        <Section key={f.code} t={t} title={f.label} hint={f.description}>
          <div style={{ border: `1px solid ${t.border}`, borderRadius: 8, background: t.bgCard, overflowX: 'auto' }}>
            <table style={{ borderCollapse: 'collapse', width: '100%', minWidth: 560, fontSize: 12, color: t.text }}>
              <thead><tr><th style={th}>Kind</th><th style={th}>What it is</th><th style={th}>Typical probability</th><th style={th}>Needs</th><th style={th}>Default</th></tr></thead>
              <tbody>
                {f.types.map(x => (
                  <tr key={x.code} style={{ borderTop: `1px solid ${t.border}` }}>
                    <td style={{ padding: '5px 8px', fontWeight: 700, whiteSpace: 'nowrap' }}>{x.label}{x.kind === 'intel' && <span style={{ color: t.textFaint, fontWeight: 500 }}> · intel</span>}</td>
                    <td style={{ padding: '5px 8px', color: t.textMuted }}>{x.description}</td>
                    <td style={{ padding: '5px 8px', whiteSpace: 'nowrap' }}>{x.typical_prob[1] ? `${x.typical_prob[0]}–${x.typical_prob[1]}%` : '—'}</td>
                    <td style={{ padding: '5px 8px', color: t.textMuted }}>{x.requires.length ? x.requires.map(r => r.replace(/_/g, ' ')).join(', ') : '—'}</td>
                    <td style={{ padding: '5px 8px', whiteSpace: 'nowrap' }}>{x.watchlist ? '👁 Watchlist' : 'In forecast'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Section>
      ))}
      <Section t={t} title="Evidence" hint="How sure we are the signal is real. Rumour-grade evidence always starts on the watchlist.">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 2, fontSize: 12, color: t.text }}>
          {cat.evidence.map(e => <div key={e.code}><b>{e.label}</b> — <span style={{ color: t.textMuted }}>{e.description}</span></div>)}
        </div>
      </Section>
      <Section t={t} title="Date certainty">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 2, fontSize: 12, color: t.text }}>
          {cat.date_basis.map(e => <div key={e.code}><b>{e.label}</b> — <span style={{ color: t.textMuted }}>{e.description}</span></div>)}
        </div>
      </Section>
    </div>
  )
}
