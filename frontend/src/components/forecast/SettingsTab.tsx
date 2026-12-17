// The Settings tab of the forecast workspace. It is three separate blocks stacked on one page (the alias rules have their own page, AliasRulesTab.tsx):
//   SettingsForm  the forecast-wide numbers (bands, horizon, projection, CRM stage and column names);
//   Roles         the in-app list of who is Sales, Forecasting or InfraDev NDA;
//   SampleData    fictional demand for trying the app out.
// The settings object lives in the parent (it is needed by other tabs too), so SettingsForm gets it as a
// prop and hands the saved copy back through `onSettings`. Everyone can read the form. Only people with the
// Forecasting role (or an app admin) can change it, and the server checks that again.
// The units to watch: percentages are held as 0 to 1 on the server and as whole numbers in the boxes here.
/**
 * SettingsTab — forecast-wide settings (Forecasting Management edits; others
 * read) and in-app persona roles.
 *
 *   Confidence bands   firm / likely thresholds on P(opportunity) × P(solution)
 *   Horizon, currency  default quarters shown; currency of target/win prices
 *   Auto-enrichment    also search routes for high-confidence readings
 *   CRM stages         which stage names mean won / lost
 *   CRM columns        extra header names per import field (on top of the
 *                      built-in Salesforce spellings)
 *   Roles              in-app persona fallback until identity groups exist
 */
import { useEffect, useState } from 'react'
import { api } from '../../api/client'
import { NumberInput } from '../NumberInput'
import type {
  SampleDataStatus, FillTargetPricesResult, ForecastRole, ForecastRoleRecord, ForecastSettings, ForecastViewer,
} from '../../types'
import { useTheme } from '../../theme'
import { useNarrow } from './narrow'
import { iconBtn, inputStyle, scrollerStyle } from '../fullViewChrome'
import { ROLE_LABEL, errText } from './forecastUi'
import { useAsv } from './Asv'
import { Hint } from './Hint'

type T = ReturnType<typeof useTheme>

// The fields of a CRM import file, as [key, label]. Each one gets a box in "CRM columns" where Forecasting can add
// extra header names for it. The importer tries those names first, then the built-in Salesforce ones.
const IMPORT_FIELDS: [string, string][] = [
  ['opportunity_id', 'Opportunity ID'], ['opportunity_name', 'Opportunity name'], ['customer', 'Customer'],
  ['owner', 'Owner'], ['solution_architect', 'Solution architect'], ['stage', 'Stage'],
  ['commit_status', 'Commit status'], ['description', 'Description'], ['segment', 'Customer segment'], ['vertical', 'Vertical / industry'], ['probability', 'Probability'],
  ['close_date', 'Close date'], ['nda', 'NDA flag'], ['pre_opportunity_id', 'RouteBuilder ID'],
  ['product', 'Product'], ['bandwidth', 'Bandwidth'], ['quantity', 'Quantity'], ['a_end', 'A-end'], ['z_end', 'Z-end'],
  ['path', 'Path / route'], ['term', 'Term'], ['rfs', 'RFS date'], ['target_price', 'Target price'],
]

// "a, b ,, c" becomes ['a','b','c']. Used for every comma-separated box on this page.
const list = (v: string) => v.split(',').map(x => x.trim()).filter(Boolean)

// `canEdit` follows the same rule as the server: the Forecasting role, or an app admin (an SSO admin, or the holder of the admin key).
export function SettingsTab({ viewer, settings, onSettings }: {
  viewer: ForecastViewer
  settings: ForecastSettings | null
  onSettings: (s: ForecastSettings) => void
}) {
  const t = useTheme()
  const phone = useNarrow()
  const canEdit = viewer.roles.includes('forecasting') || viewer.app_admin
  return (
    <div style={scrollerStyle(phone)}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 18, maxWidth: 900 }}>
        {settings && <SettingsForm t={t} key={JSON.stringify(settings)} s={settings} canEdit={canEdit} onSaved={onSettings} />}
        {canEdit && <Roles t={t} />}
        {viewer.roles.includes('infradev_nda') && <SampleData t={t} />}
        {viewer.roles.includes('infradev_nda') && <SampleBuilds t={t} />}
      </div>
    </div>
  )
}

// A titled block. All four blocks on the page use it. `hint` is the explanation, behind a small icon beside the
// title. `readOnly` is the one line that stays on the screen: the viewer cannot change these settings.
export function Section({ t, title, hint, readOnly, children }: { t: T; title: string; hint?: string; readOnly?: boolean; children: React.ReactNode }) {
  return (
    <section style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <h3 style={{ margin: 0, fontSize: 14, fontWeight: 800, color: t.text }}>{title}</h3>
          {hint && <Hint text={hint} />}
        </div>
        {readOnly && <div style={{ fontSize: 11.5, color: t.textMuted, marginTop: 2 }}>Only Forecasting Management can change these.</div>}
      </div>
      {children}
    </section>
  )
}

export function Labelled({ t, label, children }: { t: T; label: string; children: React.ReactNode }) {
  return (
    <label style={{ display: 'flex', flexDirection: 'column', gap: 3, fontSize: 11, fontWeight: 700, color: t.textFaint, textTransform: 'uppercase', letterSpacing: '0.05em' }}>
      {label}{children}
    </label>
  )
}

// The settings form. Every box is its own piece of state, started from the saved settings. The parent
// gives this component `key={JSON.stringify(settings)}`, so after a save (or any change to the settings)
// the form is thrown away and rebuilt from the new values. That is how the boxes stay in step with the server.
// The `??` defaults below match the server's own defaults, for settings saved before those fields existed.
// Band thresholds are shown as percents here and sent as fractions (75 becomes 0.75).
function SettingsForm({ t, s, canEdit, onSaved }: { t: T; s: ForecastSettings; canEdit: boolean; onSaved: (s: ForecastSettings) => void }) {
  // After a save the ASV switch may have changed, so the shell is asked to load the ASV status again and every screen follows.
  const { refresh: refreshAsv } = useAsv()
  // "Firm" and "likely" are the probability bands. A solution at or above `firm` is firm, at or above
  // `likely` is likely, anything below is speculative. They apply to P(opportunity) x P(solution).
  // The server's defaults are 75% and 40%.
  const [firm, setFirm] = useState(Math.round(s.band_firm * 100))
  const [likely, setLikely] = useState(Math.round(s.band_likely * 100))
  const [horizon, setHorizon] = useState(s.horizon_quarters)
  const [currency, setCurrency] = useState(s.currency)
  const [stale, setStale] = useState(s.stale_days ?? 45)
  const [routes, setRoutes] = useState(s.auto_enrich_routes ?? true)
  // Assume a backhaul leg for a city-level solution with no route (BR-97). On by default.
  const [fuzzy, setFuzzy] = useState(s.assume_fuzzy_backhaul ?? true)
  // Show ASV (Annual Sales Value) beside the capacity. Switching it off hides it everywhere, for example in a demo.
  const [showAsv, setShowAsv] = useState(s.show_asv ?? true)
  // The Projection settings: how many Monte Carlo runs, the chance a winning deal slips a quarter or two,
  // and which percentiles make the band (10 and 90 by default, so P10 and P90).
  const [pRuns, setPRuns] = useState(s.projection_runs ?? 2000)
  // Network Value (BR-101): the levers of the capacity optimiser. The share is shown as a percent and sent as a fraction.
  const [nvShare, setNvShare] = useState(Math.round((s.nv_market_share ?? 0.1) * 100))
  const [nvRef, setNvRef] = useState(s.nv_reference_gbps ?? 100)
  const [nvProt, setNvProt] = useState(s.nv_protection_multiplier ?? 1.4)
  const [nvRoutes, setNvRoutes] = useState(s.nv_routes_per_pair ?? 3)
  const [nvDetour, setNvDetour] = useState(s.nv_max_detour ?? 1.5)
  const [nvCirc, setNvCirc] = useState(s.nv_max_circuity ?? 2)
  const [pSlip, setPSlip] = useState(Math.round((s.projection_slip ?? 0.25) * 100))
  const [pLow, setPLow] = useState(Math.round((s.projection_low ?? 0.1) * 100))
  const [pHigh, setPHigh] = useState(Math.round((s.projection_high ?? 0.9) * 100))
  // Stage names are held as one comma-separated string while you type, and split on save.
  const [won, setWon] = useState(s.won_stages.join(', '))
  const [lost, setLost] = useState(s.lost_stages.join(', '))
  const [cols, setCols] = useState<Record<string, string>>(Object.fromEntries(Object.entries(s.crm_columns).map(([k, v]) => [k, v.join(', ')])))
  const [msg, setMsg] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  // Save checks two ordering rules first, so the person gets a plain message instead of a server error.
  // (The server checks them as well.) We send the old settings with our changes on top, so any setting this form
  // does not show is kept as it was. Empty CRM column boxes are dropped, so they fall back to the built-in names.
  async function save() {
    setError(null); setMsg(null)
    if (likely >= firm) { setError('“Likely at or above” must be below “Firm at or above”.'); return }
    if (pLow >= pHigh) { setError('The band’s low percentile must be below its high percentile.'); return }
    try {
      const saved = await api.saveForecastSettings({
        ...s, band_firm: firm / 100, band_likely: likely / 100, horizon_quarters: horizon,
        currency: currency.trim().toUpperCase(), stale_days: stale, auto_enrich_routes: routes, assume_fuzzy_backhaul: fuzzy, show_asv: showAsv, won_stages: list(won), lost_stages: list(lost),
        nv_market_share: nvShare / 100, nv_reference_gbps: nvRef, nv_protection_multiplier: nvProt, nv_routes_per_pair: nvRoutes, nv_max_detour: nvDetour, nv_max_circuity: nvCirc,
        projection_runs: pRuns, projection_slip: pSlip / 100, projection_low: pLow / 100, projection_high: pHigh / 100,
        crm_columns: Object.fromEntries(Object.entries(cols).map(([k, v]) => [k, list(v)]).filter(([, v]) => v.length)),
      })
      onSaved(saved); refreshAsv(); setMsg('Saved.')
    } catch (e) { setError(errText(e)) }
  }

  // `ro` is read-only: viewers without edit rights still see the values, but every box is disabled and there is no Save button.
  const ro = !canEdit
  return (
    <>
      <Section t={t} title="Forecast" readOnly={ro}
        hint='Bands apply to P(opportunity) × P(solution); below "likely" is speculative. A manual signal nobody has touched for the stale period is flagged for a look (7–365 days).'>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 8 }}>
          <Labelled t={t} label="Firm at or above %"><NumberInput disabled={ro} value={firm} min={1} max={100} decimals={1} hint onChange={n => setFirm(n ?? firm)} style={inputStyle(t)} /></Labelled>
          <Labelled t={t} label="Likely at or above %"><NumberInput disabled={ro} value={likely} min={0} max={99} decimals={1} hint onChange={n => setLikely(n ?? likely)} style={inputStyle(t)} /></Labelled>
          <Labelled t={t} label="Quarters shown"><NumberInput disabled={ro} value={horizon} min={1} max={40} integer hint onChange={n => setHorizon(n ?? horizon)} style={inputStyle(t)} /></Labelled>
          <Labelled t={t} label="Signal is stale after (days)"><NumberInput disabled={ro} value={stale} min={7} max={365} integer hint onChange={n => setStale(n ?? stale)} style={inputStyle(t)} /></Labelled>
          <Labelled t={t} label="Price currency"><input disabled={ro} value={currency} maxLength={3} onChange={e => setCurrency(e.target.value)} style={inputStyle(t)} /></Labelled>
        </div>
        <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 12, color: t.text }}>
          <input type="checkbox" disabled={ro} checked={routes} onChange={e => setRoutes(e.target.checked)} />
          Auto-enrichment also finds routes for high-confidence readings (so they count on segments and systems)
        </label>
        <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 12, color: t.text }}>
          <input type="checkbox" disabled={ro} checked={fuzzy} onChange={e => setFuzzy(e.target.checked)} />
          Assume a backhaul leg for a solution with no route and a city at an end (to the city's primary PoP)
          <Hint text="Where a solution is only known down to a city, the circuit still has to get from the customer to our site there, so SegmentWise counts one terrestrial leg to the city's primary PoP (or a secondary PoP or our landing station) at each city-level end. RouteWise is not affected. The legs are labelled as assumed backhaul, and switching this off shows only real routed demand." />
        </label>
      </Section>
      <Section t={t} title="Forecast circuit ASV" readOnly={ro}
        hint="Forecast circuit ASV: a rough view of capacity against revenue that we calculate ourselves. It is 12 x the TeleGeography monthly price for the country pair and circuit size, for the circuits we expect to sell. It shows only to Forecasting and InfraDev NDA, and only once a price file has been loaded on the Market tab (Analytics). Switch it off to hide it everywhere. It is never mixed with the CRM's own ASV on a deal, which is shown as CRM ASV and is never changed here.">
        <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 12, color: t.text }}>
          <input type="checkbox" disabled={ro} checked={showAsv} onChange={e => setShowAsv(e.target.checked)} />
          Show forecast circuit ASV beside RouteWise capacity
        </label>
      </Section>
      <Section t={t} title="Projection" readOnly={ro}
        hint="The overlay on the Analytics bars. Each simulated outcome wins or loses every deal as a whole (its probability), then each of its solutions on that solution's probability; a winning deal slips one or two quarters later with the chance above (a won deal never slips). The line is the average outcome; the band runs from the low to the high percentile (10 and 90 means 8 outcomes in 10 fall inside). More outcomes is steadier, slower (200–10,000).">
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 8 }}>
          <Labelled t={t} label="A winning deal slips %"><NumberInput disabled={ro} value={pSlip} min={0} max={100} integer hint onChange={n => setPSlip(n ?? pSlip)} style={inputStyle(t)} /></Labelled>
          <Labelled t={t} label="Band: low percentile"><NumberInput disabled={ro} value={pLow} min={1} max={49} integer hint onChange={n => setPLow(n ?? pLow)} style={inputStyle(t)} /></Labelled>
          <Labelled t={t} label="Band: high percentile"><NumberInput disabled={ro} value={pHigh} min={51} max={99} integer hint onChange={n => setPHigh(n ?? pHigh)} style={inputStyle(t)} /></Labelled>
          <Labelled t={t} label="Simulated outcomes"><NumberInput disabled={ro} value={pRuns} min={200} max={10000} integer hint onChange={n => setPRuns(n ?? pRuns)} style={inputStyle(t)} /></Labelled>
        </div>
      </Section>
      <Section t={t} title="Network value" readOnly={ro}
        hint="The levers of the Network Value optimiser (Analytics → Network value). Market share: how much of TeleGeography's used capacity for a sub-region pair the Perfect case may sell. Reference size: the circuit size a country pair's price is quoted at (USD a year per Gbps = 12 × the monthly price ÷ this). Protection multiplier: what a protected circuit is worth per Gbps against an unprotected one; it takes capacity on two diverse routes, so a value below 2 favours unprotected circuits, and 0 turns protection off. Routes per pair and the longest detour keep the routes sensible: only the few best routes between two markets are tried, none more than the detour times as long as the shortest.">
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 8 }}>
          <Labelled t={t} label="Market share %"><NumberInput disabled={ro} value={nvShare} min={1} max={100} integer hint onChange={n => setNvShare(n ?? nvShare)} style={inputStyle(t)} /></Labelled>
          <Labelled t={t} label="Reference size (Gbps)"><NumberInput disabled={ro} value={nvRef} min={1} hint onChange={n => setNvRef(n ?? nvRef)} style={inputStyle(t)} /></Labelled>
          <Labelled t={t} label="Protection multiplier"><NumberInput disabled={ro} value={nvProt} min={0} decimals={2} hint onChange={n => setNvProt(n ?? nvProt)} style={inputStyle(t)} /></Labelled>
          <Labelled t={t} label="Routes per pair"><NumberInput disabled={ro} value={nvRoutes} min={1} max={6} integer hint onChange={n => setNvRoutes(n ?? nvRoutes)} style={inputStyle(t)} /></Labelled>
          <Labelled t={t} label="Longest detour (×)"><NumberInput disabled={ro} value={nvDetour} min={1} max={5} decimals={2} hint onChange={n => setNvDetour(n ?? nvDetour)} style={inputStyle(t)} /></Labelled>
          <Labelled t={t} label="Longest wander (× straight line)"><NumberInput disabled={ro} value={nvCirc} min={1} max={10} decimals={2} hint onChange={n => setNvCirc(n ?? nvCirc)} style={inputStyle(t)} /></Labelled>
        </div>
      </Section>
      <Section t={t} title="CRM stages" hint="Comma-separated. A stage containing one of these words is won or lost; anything else is open.">
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 8 }}>
          <Labelled t={t} label="Won stages"><input disabled={ro} value={won} onChange={e => setWon(e.target.value)} style={inputStyle(t)} /></Labelled>
          <Labelled t={t} label="Lost stages"><input disabled={ro} value={lost} onChange={e => setLost(e.target.value)} style={inputStyle(t)} /></Labelled>
        </div>
      </Section>
      <Section t={t} title="CRM columns" hint="Extra column headers per field, comma-separated, tried before the built-in Salesforce names. Leave blank to use the built-ins.">
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 8 }}>
          {IMPORT_FIELDS.map(([k, label]) => (
            <Labelled key={k} t={t} label={label}>
              <input disabled={ro} value={cols[k] ?? ''} onChange={e => setCols({ ...cols, [k]: e.target.value })} placeholder="built-in names" style={inputStyle(t)} />
            </Labelled>
          ))}
        </div>
      </Section>
      {canEdit && (
        <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
          <button type="button" onClick={() => void save()} style={iconBtn(t, t.green)}>Save settings</button>
          {msg && <span style={{ fontSize: 12, color: t.green }}>{msg}</span>}
          {error && <span style={{ fontSize: 12, color: t.red }}>⚠ {error}</span>}
        </div>
      )}
    </>
  )
}

// Adds or removes one role from a list, without changing the original.
function withRole(roles: ForecastRole[], role: ForecastRole, on: boolean): ForecastRole[] {
  return on ? [...roles, role] : roles.filter(x => x !== role)
}

// Simulated future builds (BR-100): a set of scheduled capacity upgrades to try the supply-over-time views with. It is separate from the simulated
// demand above, with its own buttons: loading or removing one never touches the other. Real builds (typed in or uploaded) are never touched.
// The set: owned / consortium / IRU wet segments, 200G to 2T, spread over the next four quarters. Loading again replaces the last set.
function SampleBuilds({ t }: { t: T }) {
  const [loaded, setLoaded] = useState<number | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => { api.getSampleBuilds().then(r => setLoaded(r.loaded)).catch(e => setError(errText(e))) }, [])
  async function run(job: () => Promise<{ loaded: number }>) {
    setBusy(true); setError(null)
    try { setLoaded((await job()).loaded) } catch (e) { setError(errText(e)) } finally { setBusy(false) }
  }
  return (
    <Section t={t} title="Simulated future builds" hint="Scheduled capacity upgrades (Future Build Capacity) so you can try the supply-over-time views: owned, consortium and IRU wet segments on about twenty cables, 200G to 2T, spread over the next four quarters, some part-reserved. Separate from the simulated demand: its buttons never load or remove demand, and loading or removing builds never touches demand. Builds you entered or uploaded yourself are never touched.">
      {loaded != null && loaded > 0 && <div style={{ fontSize: 12, color: t.text }}>Loaded: {loaded} simulated builds</div>}
      {error && <div style={{ fontSize: 12, color: t.red }}>⚠ {error}</div>}
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        {!loaded && <button type="button" disabled={busy} onClick={() => void run(api.loadSampleBuilds)} style={iconBtn(t, t.green)}>Load simulated builds</button>}
        {!!loaded && <button type="button" disabled={busy} onClick={() => void run(api.loadSampleBuilds)} style={iconBtn(t, t.blue)}>Reload simulated builds</button>}
        {!!loaded && <button type="button" disabled={busy} onClick={() => void run(api.removeSampleBuilds)} style={iconBtn(t, t.red)}>Remove simulated builds</button>}
      </div>
    </Section>
  )
}

// The in-app list of people and their roles. The server adds these to the roles that come from the
// identity provider's groups (SSO). It is a stop-gap until IT creates the groups, so it is only shown to
// people who can edit settings. Keys are lower-case e-mail or username. Ticking a box saves at once.
// Roles: sales (Sales / Solutions), forecasting (Forecasting Management), infradev_nda (InfraDev NDA, the only one who sees NDA deals in full).
function Roles({ t }: { t: T }) {
  const [roles, setRoles] = useState<ForecastRoleRecord[]>([])
  const [user, setUser] = useState('')
  const [pick, setPick] = useState<ForecastRole[]>([])
  const [error, setError] = useState<string | null>(null)
  const all: ForecastRole[] = ['sales', 'forecasting', 'infradev_nda']
  useEffect(() => { api.getForecastRoles().then(setRoles).catch(() => setRoles([])) }, [])

  // The server sends back the stored record, and we swap it in, keeping the list sorted by user.
  async function save(u: string, r: ForecastRole[]) {
    setError(null)
    try {
      const rec = await api.setForecastRoles(u, r)
      setRoles(prev => [...prev.filter(x => x.user !== rec.user), rec].sort((a, b) => a.user.localeCompare(b.user)))
    } catch (e) { setError(errText(e)) }
  }
  async function remove(u: string) {
    setError(null)
    try { await api.deleteForecastRoles(u); setRoles(prev => prev.filter(x => x.user !== u)) } catch (e) { setError(errText(e)) }
  }

  return (
    <Section t={t} title="Roles" hint="In-app personas, used alongside identity-provider groups (SSO). Keyed by e-mail or username.">
      {roles.map(r => (
        <div key={r.user} style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', fontSize: 12, color: t.text }}>
          <span style={{ minWidth: 180, fontWeight: 700 }}>{r.user}</span>
          {all.map(role => (
            <label key={role} style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
              <input type="checkbox" checked={r.roles.includes(role)}
                onChange={e => void save(r.user, withRole(r.roles, role, e.target.checked))} />
              {ROLE_LABEL[role]}
            </label>
          ))}
          <button type="button" onClick={() => void remove(r.user)} style={{ ...iconBtn(t), padding: '2px 8px', marginLeft: 'auto' }}>Remove</button>
        </div>
      ))}
      <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', fontSize: 12, color: t.text }}>
        <input value={user} onChange={e => setUser(e.target.value)} placeholder="name@company.com" style={{ ...inputStyle(t), flex: '0 1 220px' }} />
        {all.map(role => (
          <label key={role} style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
            <input type="checkbox" checked={pick.includes(role)} onChange={e => setPick(e.target.checked ? [...pick, role] : pick.filter(x => x !== role))} />
            {ROLE_LABEL[role]}
          </label>
        ))}
        <button type="button" disabled={!user.trim() || !pick.length} onClick={() => { void save(user.trim().toLowerCase(), pick); setUser(''); setPick([]) }}
          style={{ ...iconBtn(t, t.green), opacity: user.trim() && pick.length ? 1 : 0.5 }}>Add</button>
      </div>
      {error && <div style={{ fontSize: 12, color: t.red }}>⚠ {error}</div>}
    </Section>
  )
}

// Fictional demo data, so every screen can be tried without real customers. Loading runs as a background
// job on the server (it does a route search for each corridor, so it takes a minute or more) and we ask for its
// status every 2.5 seconds while it runs. Everything the job creates is tagged, so "Remove it all" is one
// click. This block is shown only to InfraDev NDA users.
// The "week 1" and "week 2" downloads are fake CRM files for trying out the CRM import: week 2 has changed probabilities, dropped and new deals.
/** Simulated demand to try the features with. Loads in the background
 *  (it runs a route search per corridor), removes in one click. */
function SampleData({ t }: { t: T }) {
  const [st, setSt] = useState<SampleDataStatus | null>(null)
  const [error, setError] = useState<string | null>(null)
  // While a job runs, the loaded counts are hidden and the buttons are disabled.
  const running = st?.job.state === 'running'

  useEffect(() => { api.getSampleData().then(setSt).catch(e => setError(errText(e))) }, [])
  useEffect(() => {
    if (!running) return
    const timer = setInterval(() => { api.getSampleData().then(setSt).catch(() => undefined) }, 2500)
    return () => clearInterval(timer)
  }, [running])

  // `reset` clears the earlier sample data first (the "Reload" buttons), and `scale` picks the big set. We keep the
  // old `loaded` flag when the job starts so the buttons do not flicker, and the polling effect takes over from there.
  async function load(reset: boolean, scale = false) {
    setError(null)
    try { const job = await api.loadSampleData(reset, scale); setSt(prev => ({ loaded: prev?.loaded ?? false, job })) }
    catch (e) { setError(errText(e)) }
  }
  async function remove() {
    setError(null)
    try { await api.removeSampleData(); setSt(await api.getSampleData()) } catch (e) { setError(errText(e)) }
  }

  // Fill target prices: gives deals a monthly target price around the TeleGeography price, so the price graph has points to draw. It sits here
  // because it is only a way to try the features out. Counts come back, never deal detail.
  const [replace, setReplace] = useState(false)
  const [filling, setFilling] = useState(false)
  const [filled, setFilled] = useState<FillTargetPricesResult | null>(null)
  async function fillPrices() {
    const what = replace ? 'This replaces target prices that are already set, on every deal with a clear country pair.' : 'This sets a target price on every deal with a clear country pair that has none yet.'
    if (!window.confirm(`${what} Prices are set around the TeleGeography price: some above, some level, some below. Forecast demand does not change. Continue?`)) return
    setFilling(true); setError(null); setFilled(null)
    try { setFilled(await api.fillTargetPrices(replace)) } catch (e) { setError(errText(e)) } finally { setFilling(false) }
  }

  const levels = st?.by_enrichment ?? {}
  return (
    <Section t={t} title="Simulated demand" hint="Fictional customers and deals so you can try every feature. The CRM opportunities arrive through the real weekly import (read-only, replaced each week); the manual pre-opportunities (classified by driver and evidence, some on the watchlist), their earlier history (converted, retired, lost), market intel, verification and notes are RouteBuilder enrichment (kept). Demo set: ~65 deals. At scale: 3,000 deals, 100 sellers, 50 architects, 11 verticals, 6 segments. Everything is tagged and removed in one click.">
      {st?.loaded && !running && (
        <div style={{ fontSize: 12, color: t.text }}>
          Loaded: {st.crm_deals} CRM deals · {st.pre_opportunities} pre-opportunities ·
          {' '}{levels.verified ?? 0} verified, {levels.auto_high ?? 0} auto high, {levels.auto_low ?? 0} auto low, {levels.unenriched ?? 0} unenriched
        </div>
      )}
      {running && (
        <div role="status" style={{ fontSize: 12, color: t.textMuted }}>
          ⏳ {st?.job.stage} · {st?.job.route_searches ?? 0} route searches · {st?.job.seconds ?? 0}s (about 90 seconds for the demo set, about 6 minutes at scale)
        </div>
      )}
      {st?.job.state === 'done' && st.job.result?.notes.map((n, i) => <div key={i} style={{ fontSize: 11.5, color: t.orange }}>{n}</div>)}
      {(st?.job.error || error) && <div style={{ fontSize: 12, color: t.red }}>⚠ {st?.job.error ?? error}</div>}
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        {!st?.loaded && !running && <button type="button" onClick={() => void load(false)} style={iconBtn(t, t.green)}>Load simulated demand (demo: ~65 deals)</button>}
        {!st?.loaded && !running && <button type="button" onClick={() => void load(false, true)} style={iconBtn(t, t.green)} title="3,000 CRM opportunities, 100 sellers, 50 architects, ~700 customers across 11 verticals and 6 segments, plus ~200 pre-opportunities">Load at scale (3,000 deals)</button>}
        {st?.loaded && <button type="button" disabled={running} onClick={() => void load(true)} style={iconBtn(t, t.blue)}>Reload demo set</button>}
        {st?.loaded && <button type="button" disabled={running} onClick={() => void load(true, true)} style={iconBtn(t, t.blue)}>Reload at scale</button>}
        {st?.loaded && <button type="button" disabled={running} onClick={() => void remove()} style={iconBtn(t, t.red)}>Remove it all</button>}
        {st?.loaded && <>
          <button type="button" onClick={() => void api.downloadSampleSnapshot(1)} style={iconBtn(t)}>Download CRM snapshot (week 1)</button>
          <button type="button" onClick={() => void api.downloadSampleSnapshot(2)} style={iconBtn(t)} title="Changed probabilities, won/lost, dropped and new deals, one automatic merge">Download next week's snapshot (week 2)</button>
        </>}
      </div>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        <button type="button" disabled={filling || running} onClick={() => void fillPrices()} style={iconBtn(t, t.blue)}>Fill target prices</button>
        <label style={{ fontSize: 11.5, color: t.textFaint, display: 'inline-flex', alignItems: 'center', gap: 4 }}>
          <input type="checkbox" checked={replace} onChange={e => setReplace(e.target.checked)} /> replace those already set
        </label>
        <Hint text="Sets each deal's target price (monthly MRC per circuit) around the TeleGeography price for its country pair: about a third a little above it, a third about level and a third below. It is for getting the price graph going; real target prices come from the customer. Needs the TeleGeography price file (Analytics → Market). Only lit leases between two different countries with a price are filled. Forecast demand and ASV do not change." />
      </div>
      {filled && <div style={{ fontSize: 12, color: t.textMuted }}>Set {(filled.filled + filled.replaced).toLocaleString()} target prices on {filled.deals.toLocaleString()} deals ({filled.higher} above, {filled.around} level, {filled.lower} below the market); {filled.kept.toLocaleString()} kept as they were, {filled.no_price.toLocaleString()} had no market price{filled.nda_skipped > 0 ? `, ${filled.nda_skipped} NDA left alone` : ''}.</div>}
      {st?.loaded && <div style={{ fontSize: 11.5, color: t.textFaint }}>Try the week-2 file under CRM import to see changed, absent, new and merged deals. Sales owners to type as your name: priya nair, daniel kwok, mei lin chen, tom walker, ana silva, kenji sato.</div>}
    </Section>
  )
}
