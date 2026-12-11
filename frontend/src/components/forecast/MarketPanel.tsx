/**
 * The Market tab of Analytics — our demand beside the wider market (business-rules BR-92).
 *
 * The market is TeleGeography's Subregion-to-Subregion capacity data: the bandwidth USED across borders between each pair of its 13
 * sub-regions, per year, in Gbps. Our demand is sales — growth — so it is compared with the market's GROWTH, not its stock: our NEW lit
 * demand landing in the chosen years (probability-weighted, the end-to-end circuit once, border-crossing circuits only) against the
 * Gbps the market added over the same years. A total share of the market (in-service capacity at a point in time) is not shown yet.
 * Only Forecasting and InfraDev NDA see it: the data is licensed (© TeleGeography), loaded here by upload and never kept in the repository.
 */
// Where it sits: the "Market" view of the Analytics tab (AnalyticsTab mounts it with the shared
// demand filters `f`). Numbers come from GET market and market-share. The share maths is on the
// server (BR-92), here we only show it.
// The market file is licensed, so it is uploaded here and kept in the application database. It is
// never committed to the repo, and tests use made-up workbooks instead.
// Idea: we compare our NEW demand with the market's GROWTH over the same years. We do not compare
// it with the market's total size.
import { useRef, useState } from 'react'
import { api } from '../../api/client'
import type { MarketRow, MarketShare, MarketStatus } from '../../types'
import { useTheme } from '../../theme'
import { demandQuery as query } from './demandView'
import type { DemandViewFilters as Filters } from './demandView'
import { fmtGbps, uploadErrText } from './forecastUi'
import { Hint } from './Hint'
import { useFetch } from './useFetch'
import { PricePanel } from './PricePanel'
import { ImportTable } from './ImportTable'

type T = ReturnType<typeof useTheme>

// A share as a percentage. No value shows a dash, and anything real but tiny shows "<0.1%" so it
// doesn't look like zero.
const pct = (v: number | null): string => {
  if (v === null) return '—'
  if (v === 0) return '0%'
  return v < 0.001 ? '<0.1%' : `${Math.round(v * 1000) / 10}%`
}

// Turns whatever was thrown into a message we can show.
function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

// The status strip with the upload / replace / remove buttons. The file input is hidden and the
// button clicks it. Remove asks first, because it deletes the licensed data from this application.
function Upload({ t, status, onChanged }: { t: T; status: MarketStatus; onChanged: () => void }) {
  const input = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // True right after an upload, so the import table opens by itself to show what was read.
  const [fresh, setFresh] = useState(false)
  async function send(file: File) {
    setBusy(true); setError(null)
    // Clear the file box so choosing the same file again still counts as a change.
    try { await api.uploadMarket(file); setFresh(true); onChanged() } catch (e) { setError(uploadErrText(e)) } finally { setBusy(false); if (input.current) input.current.value = '' }
  }
  async function remove() {
    if (!window.confirm('Remove the TeleGeography data from this application?')) return
    setBusy(true); setError(null)
    try { await api.deleteMarket(); onChanged() } catch (e) { setError(errText(e)) } finally { setBusy(false) }
  }
  const btn: React.CSSProperties = { padding: '5px 12px', borderRadius: 14, fontSize: 12, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit', border: `1px solid ${t.blue}88`, background: t.blue + '1f', color: t.blue }
  return (
    <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', padding: '10px 12px', border: `1px solid ${t.border}`, borderRadius: 8, background: t.bgCard }}>
      <div style={{ flex: '1 1 320px', fontSize: 12.5, color: t.textMuted }}>
        {status.loaded
          ? <><b style={{ color: t.text }}>{status.source}</b>{status.report ? ` · ${status.report}` : ''} · {status.rows} rows · {status.years?.[0]}–{status.years?.[status.years.length - 1]} · loaded by {status.uploaded_by ?? 'someone'} on {(status.uploaded_at ?? '').slice(0, 10)} ({status.filename})</>
          : <>No market data is loaded. Upload TeleGeography’s <b>Subregion-to-Subregion</b> workbook (.xlsx). It is licensed, so it is kept in this application only — never in the repository — and only Forecasting and InfraDev NDA see it.</>}
      </div>
      <input ref={input} type="file" accept=".xlsx,.xlsm" hidden onChange={e => { const f = e.target.files?.[0]; if (f) void send(f) }} />
      <button type="button" disabled={busy} onClick={() => input.current?.click()} style={btn}>{status.loaded ? 'Replace file' : 'Upload file'}</button>
      {status.loaded && <button type="button" disabled={busy} onClick={() => void remove()} style={{ ...btn, border: `1px solid ${t.border}`, background: 'none', color: t.textMuted }}>Remove</button>}
      {error && <div style={{ flexBasis: '100%', fontSize: 12, color: t.red }}>⚠ {error}</div>}
      {status.loaded && <ImportTable t={t} report={status.import_report} open={fresh} />}
    </div>
  )
}

// One headline number. `info` is what it means, behind an icon in the label row; `sub` is a short data caption.
function Tile({ t, label, value, sub, info }: { t: T; label: string; value: string; sub?: string; info: string }) {
  return (
    <div style={{ flex: '1 1 200px', padding: '10px 12px', border: `1px solid ${t.border}`, borderRadius: 8, background: t.bgCard }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, fontWeight: 700, letterSpacing: '0.05em', textTransform: 'uppercase', color: t.textFaint }}>{label}<Hint text={info} /></div>
      <div style={{ fontSize: 20, fontWeight: 800, color: t.text }}>{value}</div>
      {sub && <div style={{ fontSize: 11.5, color: t.textMuted }}>{sub}</div>}
    </div>
  )
}

// One row per sub-region pair (TeleGeography's 13 sub-regions). The little bar is our share, drawn
// against the biggest share in the table, so it shows which pairs we do best in. It is not an
// absolute scale.
function ShareTable({ t, rows, from, to }: { t: T; rows: MarketRow[]; from: number; to: number }) {
  const maxShare = Math.max(...rows.map(r => r.share ?? 0), 1e-9)
  const th: React.CSSProperties = { textAlign: 'left', padding: '5px 8px', color: t.textFaint, borderBottom: `1px solid ${t.border}`, fontWeight: 700, whiteSpace: 'nowrap' }
  const td: React.CSSProperties = { padding: '5px 8px', borderBottom: `1px solid ${t.border}`, color: t.text }
  const num: React.CSSProperties = { ...td, textAlign: 'right', fontVariantNumeric: 'tabular-nums' }
  const period = from === to ? String(to) : `${from}–${to}`
  return (
    <div style={{ overflowX: 'auto', border: `1px solid ${t.border}`, borderRadius: 8, background: t.bgCard }}>
      <table style={{ borderCollapse: 'collapse', fontSize: 12, minWidth: 820, width: '100%' }}>
        <thead><tr>
          <th style={th}>Sub-region pair</th><th style={{ ...th, textAlign: 'right' }}>Market used, end {to}</th><th style={{ ...th, textAlign: 'right' }}>Market growth {period}</th>
          <th style={{ ...th, textAlign: 'right' }}>Market growth / yr</th><th style={{ ...th, textAlign: 'right' }}>Our new lit demand</th><th style={th}>Our share of new growth</th><th style={{ ...th, textAlign: 'right' }}>Deals</th>
        </tr></thead>
        <tbody>
          {rows.map(r => (
            <tr key={r.key}>
              <td style={td}><b>{r.label}</b>{r.region1 && r.region2 ? <span style={{ color: t.textFaint }}> · {r.region1 === r.region2 ? r.region1 : `${r.region1} ↔ ${r.region2}`}</span> : null}</td>
              <td style={num}>{r.market_end_gbps === null ? '—' : fmtGbps(r.market_end_gbps)}</td>
              <td style={num}>{r.market_growth_gbps === null ? '—' : fmtGbps(r.market_growth_gbps)}</td>
              <td style={num}>{r.market_cagr === null ? '—' : pct(r.market_cagr)}</td>
              <td style={num}>{r.ours_new_gbps > 0 ? fmtGbps(r.ours_new_gbps) : '—'}</td>
              <td style={td}>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                  <span aria-hidden style={{ display: 'inline-block', height: 8, width: 90, background: t.border, borderRadius: 4, overflow: 'hidden' }}>
                    <span style={{ display: 'block', height: '100%', width: `${Math.min(100, ((r.share ?? 0) / maxShare) * 100)}%`, background: t.blue }} />
                  </span>
                  <span style={{ minWidth: 44, fontVariantNumeric: 'tabular-nums' }}>{pct(r.share)}</span>
                </span>
              </td>
              <td style={num}>{r.deals || '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

// `rev` is bumped after an upload or a removal so both fetches run again. The year range only
// offers a window around today. `from` defaults to next year, and `to` is never before `from`.
export function MarketPanel({ t, phone, f }: { t: T; phone: boolean; f: Filters }) {
  const [rev, setRev] = useState(0)
  const [only, setOnly] = useState(true)
  // Is a market file loaded, and what is in it.
  const status = useFetch<MarketStatus>(() => api.getMarket(), [rev])
  const thisYear = new Date().getFullYear()
  const years = (status.data?.years ?? []).filter(y => y >= thisYear - 1 && y <= thisYear + 9)
  const [pickFrom, setPickFrom] = useState<number | null>(null)
  const [pickTo, setPickTo] = useState<number | null>(null)
  const from = pickFrom !== null && years.includes(pickFrom) ? pickFrom : (years.find(y => y >= thisYear + 1) ?? years[0] ?? thisYear + 1)
  const to = Math.max(from, pickTo !== null && years.includes(pickTo) ? pickTo : from)
  // Only asks for the share once a file is loaded (`null` skips the request). It re-runs for any
  // filter that changes our demand, and for the years.
  const share = useFetch<MarketShare>(status.data?.loaded ? () => api.getMarketShare(query(f, { from_year: from, to_year: to })) : null,
    [status.data?.loaded, rev, from, to, f.bands.join(), f.includeWon, f.includeWatchlist, f.serviceType, f.commercial, f.sliceKey])
  // By default hide pairs where we have no demand, so the table is not mostly empty rows.
  const rows = (share.data?.rows ?? []).filter(r => !only || r.ours_new_gbps > 0)
  // Countries whose sub-region we had to guess, because TeleGeography's country lists are not in
  // the file. We list them under the table.
  const uncertain = Object.values(status.data?.uncertain_countries ?? {})
  const yearSelect = (label: string, value: number, set: (n: number) => void) => (
    <label>{label}{' '}
      <select value={value} onChange={e => set(Number(e.target.value))} style={{ fontSize: 12.5 }}>
        {(years.length ? years : [value]).map(y => <option key={y} value={y}>{y}</option>)}
      </select>
    </label>
  )
  const period = from === to ? String(to) : `${from}–${to}`
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      {status.error && <div style={{ fontSize: 12.5, color: t.red }}>⚠ {status.error}</div>}
      {status.data && <Upload t={t} status={status.data} onChanged={() => setRev(r => r + 1)} />}
      <PricePanel t={t} />
      {status.data?.loaded && (
        <>
          <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap', fontSize: 12.5, color: t.textMuted }}>
            {yearSelect('From year', from, n => { setPickFrom(n); if (n > to) setPickTo(n) })}
            {yearSelect('to', to, n => setPickTo(Math.max(n, from)))}
            <label style={{ display: 'inline-flex', gap: 5, alignItems: 'center' }}>
              <input type="checkbox" checked={only} onChange={e => setOnly(e.target.checked)} /> Only pairs where we have demand
            </label>
            {share.loading && <span>updating…</span>}
            <Hint text="Our demand is sales — growth — so it is set against the market’s growth, not its size: ours is the NEW lit demand landing in the chosen years (probability-weighted Gbps, the end-to-end circuit once, across the bands and slice you have on; dark fibre and spectrum are not in the market figure), the market’s is the Gbps it added over the same years. A total market share — our in-service capacity against everything the market has in use, at a point in time — is not shown yet: it needs our consumed capacity by sub-region pair, and the segment-level capacity records cannot give that. East Asia includes South-East Asia in this data, so Hong Kong–Singapore, Japan–Singapore and Japan–Korea are all “East Asia ↔ East Asia”." />
          </div>
          {share.error && <div style={{ fontSize: 12.5, color: t.red }}>⚠ {share.error}</div>}
          {share.data && (
            <>
              <div style={{ display: 'flex', gap: 10, flexWrap: phone ? 'wrap' : 'nowrap' }}>
                <Tile t={t} label="Our new lit demand" value={fmtGbps(share.data.totals.ours_new_gbps)} sub={`${period} · ${share.data.totals.pairs} sub-region pairs`} info={`Our new lit demand landing in ${period}, on the ${share.data.totals.pairs} sub-region pairs the market also grew on.`} />
                <Tile t={t} label="Market growth, same pairs" value={fmtGbps(share.data.totals.market_growth_gbps)} info={`TeleGeography used capacity added in ${period}.`} />
                <Tile t={t} label="Our share of new growth" value={pct(share.data.totals.share)} info="Ours ÷ the market’s growth, on those pairs." />
              </div>
              <ShareTable t={t} rows={rows} from={from} to={to} />
              <div style={{ fontSize: 11.5, color: t.textFaint, lineHeight: 1.55 }}>
                Circuits that stay inside one country ({fmtGbps(share.data.domestic_left_out_gbps)}) are left out, as TeleGeography excludes domestic.
                {share.data.unassigned_countries.length > 0 && ` Countries with no sub-region: ${share.data.unassigned_countries.join(', ')}.`}
                {uncertain.length > 0 && ` TeleGeography’s country lists are not in the file, so these placements are our reading: ${uncertain.join('; ')}.`}
                {' '}© TeleGeography.
              </div>
            </>
          )}
        </>
      )}
    </div>
  )
}
