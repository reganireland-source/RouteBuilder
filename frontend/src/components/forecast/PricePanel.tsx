/**
 * The wavelength price upload (business-rules BR-96): the TeleGeography price file behind ASV, Annual Sales Value.
 *
 * It sits on the Market tab next to the capacity file, works the same way (upload, replace, remove) and has the same audience: Forecasting
 * and InfraDev NDA. The file is licensed, so it is kept in this application only and never in the repository. An upload stores the latest
 * price for every country pair and size, which is all the calculations read, and keeps the whole history for a Price Trend Analyser
 * that does not exist yet. The upload changes ASV everywhere straight away.
 */
// Where it sits: MarketPanel mounts it above the capacity upload. The status comes from AsvContext (loaded once by DemandShell), and after
// an upload or a removal we ask the shell to load it again, so every screen follows.
import { useRef, useState } from 'react'
import { api } from '../../api/client'
import type { FillTargetPricesResult } from '../../types'
import { useTheme } from '../../theme'
import { useAsv } from './Asv'
import { errText, uploadErrText } from './forecastUi'
import { ImportTable } from './ImportTable'
import { Hint } from './Hint'

type T = ReturnType<typeof useTheme>

export function PricePanel({ t }: { t: T }) {
  const { status, refresh } = useAsv()
  const input = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // True right after an upload, so the import table opens by itself to show what was read. It stays folded away on later visits.
  const [fresh, setFresh] = useState(false)
  // The file box is cleared afterwards so choosing the same file again still counts as a change.
  async function send(file: File) {
    setBusy(true); setError(null)
    try { await api.uploadPrices(file); setFresh(true); refresh() } catch (e) { setError(uploadErrText(e)) } finally { setBusy(false); if (input.current) input.current.value = '' }
  }
  async function remove() {
    if (!window.confirm('Remove the TeleGeography price data from this application? ASV will disappear until a file is loaded again.')) return
    setBusy(true); setError(null)
    try { await api.deletePrices(); refresh() } catch (e) { setError(errText(e)) } finally { setBusy(false) }
  }
  // Fill target prices: gives deals a monthly target price around the market price, so the price graph has points to draw. Counts come back, not deals.
  const [replace, setReplace] = useState(false)
  const [filled, setFilled] = useState<FillTargetPricesResult | null>(null)
  async function fillPrices() {
    const what = replace ? 'This replaces target prices that are already set, on every deal with a clear country pair.' : 'This sets a target price on every deal with a clear country pair that has none yet.'
    if (!window.confirm(`${what} Prices are set around the TeleGeography price: some above, some level, some below. Forecast demand does not change. Continue?`)) return
    setBusy(true); setError(null); setFilled(null)
    try { setFilled(await api.fillTargetPrices(replace)) } catch (e) { setError(errText(e)) } finally { setBusy(false) }
  }
  const btn: React.CSSProperties = { padding: '5px 12px', borderRadius: 14, fontSize: 12, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit', border: `1px solid ${t.blue}88`, background: t.blue + '1f', color: t.blue }
  const loaded = !!status?.loaded
  const unmatched = status?.unmatched ?? []
  return (
    <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', padding: '10px 12px', border: `1px solid ${t.border}`, borderRadius: 8, background: t.bgCard }}>
      <div style={{ flex: '1 1 320px', fontSize: 12.5, color: t.textMuted }}>
        <b style={{ color: t.text }}>Wavelength prices</b>{' '}
        <Hint text="These prices feed ASV, Annual Sales Value. The file is licensed, so it is kept in this application only, never in the repository, and only Forecasting and InfraDev NDA see ASV. The prices are read as USD per month per circuit. It changes rarely, so this is an occasional upload." />{' '}
        {loaded
          ? <>{status?.source} · {status?.prices?.toLocaleString()} prices for {status?.country_pairs?.toLocaleString()} country pairs · newest quarter {status?.latest_quarter} · {status?.unit} · loaded by {status?.uploaded_by} on {status?.uploaded_at?.slice(0, 10)}</>
          : <>No price file is loaded, so ASV is not shown. Upload TeleGeography’s <b>Wavelengths, Statistical Summary</b> workbook (.xlsx).</>}
        {loaded && unmatched.length > 0 && <div style={{ marginTop: 3, fontSize: 11.5, color: t.textFaint }}>{unmatched.length} country names in the file did not match one of ours and were skipped: {unmatched.slice(0, 8).join(', ')}{unmatched.length > 8 ? ' …' : ''}</div>}
      </div>
      <input ref={input} type="file" accept=".xlsx,.xlsm" hidden onChange={e => { const f = e.target.files?.[0]; if (f) void send(f) }} />
      <button type="button" disabled={busy} onClick={() => input.current?.click()} style={btn}>{loaded ? 'Replace file' : 'Upload file'}</button>
      {loaded && <button type="button" disabled={busy} onClick={() => void remove()} style={{ ...btn, border: `1px solid ${t.border}`, background: 'none', color: t.textMuted }}>Remove</button>}
      {loaded && (
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
          <button type="button" disabled={busy} onClick={() => void fillPrices()} style={{ ...btn, border: `1px solid ${t.border}`, background: 'none', color: t.textMuted }}>Fill target prices</button>
          <label style={{ fontSize: 11.5, color: t.textFaint, display: 'inline-flex', alignItems: 'center', gap: 4 }}>
            <input type="checkbox" checked={replace} onChange={e => setReplace(e.target.checked)} /> replace those already set
          </label>
          <Hint text="Sets each deal's target price (monthly MRC per circuit) around the TeleGeography price for its country pair: about a third a little above it, a third about level and a third below. It is for getting the price graph going; real target prices come from the customer. Only lit leases between two different countries with a price are filled. Forecast demand and ASV do not change." />
        </span>
      )}
      {filled && <div style={{ flexBasis: '100%', fontSize: 12, color: t.textMuted }}>Set {(filled.filled + filled.replaced).toLocaleString()} target prices on {filled.deals.toLocaleString()} deals ({filled.higher} above, {filled.around} level, {filled.lower} below the market); {filled.kept.toLocaleString()} kept as they were, {filled.no_price.toLocaleString()} had no market price{filled.nda_skipped > 0 ? `, ${filled.nda_skipped} NDA left alone` : ''}.</div>}
      {error && <div style={{ flexBasis: '100%', fontSize: 12, color: t.red }}>⚠ {error}</div>}
      {loaded && <ImportTable t={t} report={status?.import_report} open={fresh} />}
    </div>
  )
}
