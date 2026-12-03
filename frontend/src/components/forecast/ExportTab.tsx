/**
 * ExportTab — the Master Export (spec §28.19): one download with everything.
 *
 * Summary tabs aggregate demand at each level (country, country pair, city pair, cable system, cable segment, PoP,
 * customer); raw tabs carry every deal, solution, circuit option and demand line so any summary can be re-cut in a
 * pivot. Excel workbook, or a zip of CSV files (one per tab). What you get follows your access: NDA deals appear as
 * quantities only unless you hold InfraDev NDA, and a seller's raw tabs hold their own deals.
 */
import { useState } from 'react'
import { api } from '../../api/client'
import type { ForecastViewer } from '../../types'
import { useTheme } from '../../theme'
import { iconBtn, inputStyle } from '../fullViewChrome'
import { CODE_FONT } from './SegmentChain'
import { errText, quarterOptions } from './forecastUi'

type T = ReturnType<typeof useTheme>
type Format = 'xlsx' | 'csv'

const SUMMARY: [string, string][] = [
  ['Overview', 'Headline demand by band, cumulative and new demand by quarter, can-we-serve-it split, enrichment coverage'],
  ['Country Demand', 'Demand in each country (a service counts once for each end’s country)'],
  ['Country Pair Demand', 'Demand between pairs of countries'],
  ['City Pair Demand', 'Demand between pairs of cities'],
  ['Cable System Demand', 'Demand on each cable system'],
  ['Segment Demand', 'Demand on each cable segment, against its Free capacity'],
  ['PoP Demand', 'Demand at each PoP — terminating there and transiting through'],
  ['Customer Demand', 'Demand by customer (Forecasting and InfraDev NDA only)'],
]
const RAW: [string, string][] = [
  ['Deals', 'One row per deal — every status, counted or not'],
  ['Solutions', 'One row per solution, with why it is or is not counted'],
  ['Circuit Options', 'One row per circuit option, with its segments end to end'],
  ['Demand Lines', 'The feed behind every summary: one row per circuit option of each counted solution'],
  ['Ref Segments · Ref PoPs', 'The network’s segments and PoPs, to join against'],
]

function accessNote(v: ForecastViewer): string {
  if (v.roles.includes('infradev_nda')) return 'You hold InfraDev NDA, so every deal is in full — NDA deals included.'
  if (v.roles.includes('forecasting')) return 'NDA deals appear as quantities only: no name, customer, end points or route.'
  return 'You get the summary tabs for the whole forecast, and raw tabs for your own deals only.'
}

export function ExportTab({ viewer }: { viewer: ForecastViewer }) {
  const t = useTheme()
  const [format, setFormat] = useState<Format>('xlsx')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [won, setWon] = useState(false)
  const [watch, setWatch] = useState(false)
  const [state, setState] = useState<{ busy: boolean; done?: string; error?: string }>({ busy: false })
  const qs = quarterOptions(24)

  async function download() {
    setState({ busy: true })
    try {
      const q = new URLSearchParams({ format })
      if (from) q.set('from', from)
      if (to) q.set('to', to)
      if (won) q.set('include_won', 'true')
      if (watch) q.set('include_watchlist', 'true')
      const r = await api.downloadMasterExport(q.toString())
      setState({ busy: false, done: `${r.filename} — ${r.tabs} tabs, ${Number(r.rows).toLocaleString()} rows` })
    } catch (e) {
      setState({ busy: false, error: errText(e) })
    }
  }

  const card: React.CSSProperties = { border: `1px solid ${t.border}`, borderRadius: 8, background: t.bgCard, padding: '12px 14px' }
  return (
    <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: '8px 16px 24px' }}>
      <div style={{ maxWidth: 1000, display: 'flex', flexDirection: 'column', gap: 14 }}>
        <p style={{ margin: 0, fontSize: 13, color: t.textMuted, maxWidth: 760 }}>
          One file with everything. The summary tabs add demand up at each level; the raw tabs hold every deal, solution, circuit option and demand line,
          so anything a summary says can be re-cut in a pivot. {accessNote(viewer)}
        </p>

        <section aria-label="Export options" style={{ ...card, display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={{ display: 'flex', gap: 22, flexWrap: 'wrap', alignItems: 'flex-end' }}>
            <fieldset style={{ border: 'none', margin: 0, padding: 0 }}>
              <legend style={{ ...cap(t), padding: 0, marginBottom: 4 }}>Format</legend>
              <div style={{ display: 'flex', gap: 14 }}>
                <Radio t={t} checked={format === 'xlsx'} onChange={() => setFormat('xlsx')} label="Excel workbook (.xlsx)" />
                <Radio t={t} checked={format === 'csv'} onChange={() => setFormat('csv')} label="CSV files (.zip, one per tab)" />
              </div>
            </fieldset>
            <Quarter t={t} label="From quarter" value={from} onChange={setFrom} options={qs} blank="This quarter" />
            <Quarter t={t} label="To quarter" value={to} onChange={setTo} options={qs} blank="Default horizon" />
            <fieldset style={{ border: 'none', margin: 0, padding: 0 }}>
              <legend style={{ ...cap(t), padding: 0, marginBottom: 4 }}>Also include</legend>
              <div style={{ display: 'flex', gap: 14 }}>
                <label style={{ display: 'flex', gap: 5, alignItems: 'center', fontSize: 12.5, color: t.text }}><input type="checkbox" checked={won} onChange={e => setWon(e.target.checked)} /> Won deals</label>
                <label style={{ display: 'flex', gap: 5, alignItems: 'center', fontSize: 12.5, color: t.text }} title="Guesses and rumours kept off the firm forecast"><input type="checkbox" checked={watch} onChange={e => setWatch(e.target.checked)} /> Watchlist upside</label>
              </div>
            </fieldset>
          </div>
          <div style={{ display: 'flex', gap: 14, alignItems: 'center', flexWrap: 'wrap' }}>
            <button type="button" onClick={() => void download()} disabled={state.busy}
              style={{ ...iconBtn(t, t.green), padding: '8px 18px', fontSize: 13.5, opacity: state.busy ? 0.6 : 1, cursor: state.busy ? 'wait' : 'pointer' }}>
              {state.busy ? 'Preparing your export…' : '⬇ Download master export'}
            </button>
            <span role="status" aria-live="polite" style={{ fontSize: 12.5, color: state.error ? t.red : t.textMuted }}>
              {statusText(state)}
            </span>
          </div>
        </section>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(340px, 1fr))', gap: 14 }}>
          <TabList t={t} title="Summary tabs" hint="demand added up at each level" items={SUMMARY} />
          <TabList t={t} title="Raw data tabs" hint="every row, ready to pivot" items={RAW} />
        </div>
      </div>
    </div>
  )
}

function statusText(s: { done?: string; error?: string }): string {
  if (s.error) return `⚠ ${s.error}`
  if (s.done) return `✓ Downloaded ${s.done}`
  return 'Demand is weighted by probability and counts verified and high-confidence solutions.'
}

const cap = (t: T): React.CSSProperties => ({ fontSize: 11, fontWeight: 700, color: t.textFaint, textTransform: 'uppercase', letterSpacing: '0.05em' })

function Radio({ t, checked, onChange, label }: { t: T; checked: boolean; onChange: () => void; label: string }) {
  return (
    <label style={{ display: 'flex', gap: 5, alignItems: 'center', fontSize: 12.5, color: t.text, cursor: 'pointer' }}>
      <input type="radio" name="export-format" checked={checked} onChange={onChange} /> {label}
    </label>
  )
}

function Quarter({ t, label, value, onChange, options, blank }: { t: T; label: string; value: string; onChange: (v: string) => void; options: string[]; blank: string }) {
  return (
    <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
      <span style={cap(t)}>{label}</span>
      <select value={value} onChange={e => onChange(e.target.value)} style={{ ...inputStyle(t), flex: '0 0 auto' }}>
        <option value="">{blank}</option>
        {options.map(q => <option key={q} value={q}>{q}</option>)}
      </select>
    </label>
  )
}

function TabList({ t, title, hint, items }: { t: T; title: string; hint: string; items: [string, string][] }) {
  return (
    <section style={{ border: `1px solid ${t.border}`, borderRadius: 8, background: t.bgCard, padding: '10px 14px' }}>
      <h2 style={{ margin: '0 0 6px', fontSize: 13, fontWeight: 700, color: t.text }}>{title} <span style={{ fontWeight: 400, color: t.textFaint }}>· {hint}</span></h2>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
        {items.map(([name, what]) => (
          <div key={name}>
            <div style={{ fontFamily: CODE_FONT, fontSize: 12, color: t.text }}>{name}</div>
            <div style={{ fontSize: 12, color: t.textMuted }}>{what}</div>
          </div>
        ))}
      </div>
    </section>
  )
}
