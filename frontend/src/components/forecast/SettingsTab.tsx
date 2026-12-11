// The Settings tab of the forecast workspace. It is four separate blocks stacked on one page:
//   SettingsForm  the forecast-wide numbers (bands, horizon, projection, CRM stage and column names);
//   AliasRules    words the Enrichment Wizard should understand ("SG3" means this PoP);
//   Roles         the in-app list of who is Sales, Forecasting or InfraDev NDA;
//   SampleData    fictional demand for trying the app out.
// The settings object lives in the parent (it is needed by other tabs too), so SettingsForm gets it as a
// prop and hands the saved copy back through `onSettings`. Everyone can read the form. Only people with the
// Forecasting role (or an app admin) can change it, and the server checks that again.
// The units to watch: percentages are held as 0 to 1 on the server and as whole numbers in the boxes here.
/**
 * SettingsTab — forecast-wide settings (Forecasting Management edits; others
 * read), the Enrichment Wizard's alias rules, and in-app persona roles.
 *
 *   Confidence bands   firm / likely thresholds on P(opportunity) × P(solution)
 *   Horizon, currency  default quarters shown; currency of target/win prices
 *   Auto-enrichment    also search routes for high-confidence readings
 *   CRM stages         which stage names mean won / lost
 *   CRM columns        extra header names per import field (on top of the
 *                      built-in Salesforce spellings)
 *   Alias rules        "this text means that end point / system / nothing"
 *   Roles              in-app persona fallback until identity groups exist
 */
import { useEffect, useState } from 'react'
import { api } from '../../api/client'
import { NumberInput } from '../NumberInput'
import type {
  SampleDataStatus, AliasRule, CableNode, CableSystem, ForecastEndpoint, ForecastRole, ForecastRoleRecord, ForecastSettings, ForecastViewer, TargetSite,
} from '../../types'
import { useTheme } from '../../theme'
import { useNarrow } from './narrow'
import { iconBtn, inputStyle, scrollerStyle } from '../fullViewChrome'
import { EndpointPicker } from './EndpointPicker'
import { ROLE_LABEL, endpointLabel, errText } from './forecastUi'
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

// `nodes`, `sites` and `systems` are only here for the alias rules (picking an end point or a cable system).
// `canEdit` follows the same rule as the server: the Forecasting role, or an app admin (an SSO admin, or the holder of the admin key).
export function SettingsTab({ viewer, settings, onSettings, nodes, sites, systems }: {
  viewer: ForecastViewer
  settings: ForecastSettings | null
  onSettings: (s: ForecastSettings) => void
  nodes: CableNode[]
  sites: TargetSite[]
  systems: CableSystem[]
}) {
  const t = useTheme()
  const phone = useNarrow()
  const canEdit = viewer.roles.includes('forecasting') || viewer.app_admin
  return (
    <div style={scrollerStyle(phone)}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 18, maxWidth: 900 }}>
        {settings && <SettingsForm t={t} key={JSON.stringify(settings)} s={settings} canEdit={canEdit} onSaved={onSettings} />}
        <AliasRules t={t} viewer={viewer} nodes={nodes} sites={sites} systems={systems} />
        {canEdit && <Roles t={t} />}
        {viewer.roles.includes('infradev_nda') && <SampleData t={t} />}
      </div>
    </div>
  )
}

// A titled block. All four blocks on the page use it. `hint` is the explanation, behind a small icon beside the
// title. `readOnly` is the one line that stays on the screen: the viewer cannot change these settings.
function Section({ t, title, hint, readOnly, children }: { t: T; title: string; hint?: string; readOnly?: boolean; children: React.ReactNode }) {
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

function Labelled({ t, label, children }: { t: T; label: string; children: React.ReactNode }) {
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
      <Section t={t} title="ASV" readOnly={ro}
        hint="Annual Sales Value, a rough view of capacity against revenue. ASV is 12 x the TeleGeography monthly price for the country pair and circuit size, for the circuits we expect to sell. It shows only to Forecasting and InfraDev NDA, and only once a price file has been loaded on the Market tab (Analytics). Switch it off to hide it everywhere.">
        <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 12, color: t.text }}>
          <input type="checkbox" disabled={ro} checked={showAsv} onChange={e => setShowAsv(e.target.checked)} />
          Show ASV beside RouteWise capacity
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

// How a rule's result is written in the list: the end point's label, "system SYSTEM-ID", or "ignore".
function aliasTarget(r: AliasRule, nodesById: Record<string, CableNode>, sitesById: Record<string, TargetSite>): string {
  if (r.kind === 'endpoint') return endpointLabel(r.endpoint, nodesById, sitesById)
  return r.kind === 'system' ? 'system ' + r.system_id : 'ignore'
}

// Adds or removes one role from a list, without changing the original.
function withRole(roles: ForecastRole[], role: ForecastRole, on: boolean): ForecastRole[] {
  return on ? [...roles, role] : roles.filter(x => x !== role)
}

// Alias rules teach the Enrichment Wizard (and auto-enrichment) the words your CRM uses. A rule says
// "when the text says X, it means this end point / this cable system / nothing at all". "Nothing" is for noise
// words that look like a place but are not. The hint under the title says taught matches count as high confidence,
// which matters because only high-confidence readings are counted in the forecast (BR-18).
// Anyone with a role can add a rule. A rule can be deleted by its creator, or by Forecasting and InfraDev NDA.
// This is still the rule-based reader. Nothing here calls an AI service.
function AliasRules({ t, viewer, nodes, sites, systems }: {
  t: T; viewer: ForecastViewer; nodes: CableNode[]; sites: TargetSite[]; systems: CableSystem[]
}) {
  const [rules, setRules] = useState<AliasRule[]>([])
  const [pattern, setPattern] = useState('')
  const [kind, setKind] = useState<AliasRule['kind']>('endpoint')
  const [endpoint, setEndpoint] = useState<ForecastEndpoint | null>(null)
  const [systemId, setSystemId] = useState('')
  const [error, setError] = useState<string | null>(null)
  // Lookups so a saved rule can show an end point as "SYEQ . Name" instead of a bare id.
  const nodesById = Object.fromEntries(nodes.map(n => [n.id, n]))
  const sitesById = Object.fromEntries(sites.map(s => [s.id, s]))
  const seesAll = viewer.roles.includes('forecasting') || viewer.roles.includes('infradev_nda')

  useEffect(() => { api.getAliasRules().then(setRules).catch(() => setRules([])) }, [])

  // The server replaces an older rule with the same words ("newest teaching wins"), and we copy that in the
  // list by dropping the old one with the same text. Only the field for the chosen kind is sent, the other is null.
  async function add() {
    setError(null)
    try {
      const r = await api.createAliasRule({ pattern, kind, endpoint: kind === 'endpoint' ? endpoint : null, system_id: kind === 'system' ? systemId : null })
      setRules(prev => [...prev.filter(x => x.pattern.toLowerCase() !== r.pattern.toLowerCase()), r])
      setPattern(''); setEndpoint(null); setSystemId('')
    } catch (e) { setError(errText(e)) }
  }
  async function remove(id: string) {
    setError(null)
    try { await api.deleteAliasRule(id); setRules(prev => prev.filter(r => r.id !== id)) } catch (e) { setError(errText(e)) }
  }

  // The Add button is on once there is some text and whatever the chosen kind needs (an end point for
  // "end point", a system for "cable system", nothing extra for "ignore").
  const ready = pattern.trim() && (kind === 'ignore' || (kind === 'endpoint' && endpoint) || (kind === 'system' && systemId))
  return (
    <Section t={t} title="Alias rules" hint="Teach the Enrichment Wizard what your CRM's wording means. Taught matches count as high confidence.">
      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
        {rules.length === 0 && <div style={{ fontSize: 12, color: t.textFaint }}>No rules yet.</div>}
        {rules.map(r => (
          <div key={r.id} style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 12, color: t.text, flexWrap: 'wrap' }}>
            <code style={{ color: t.blue }}>“{r.pattern}”</code>
            <span style={{ color: t.textMuted }}>→ {aliasTarget(r, nodesById, sitesById)}</span>
            <span style={{ color: t.textFaint, fontSize: 11 }}>{r.created_by}</span>
            {(seesAll || r.created_by === viewer.user) && (
              <button type="button" onClick={() => void remove(r.id)} style={{ ...iconBtn(t), padding: '2px 8px', marginLeft: 'auto' }}>Delete</button>
            )}
          </div>
        ))}
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 8, alignItems: 'end' }}>
        <Labelled t={t} label="When the CRM says"><input value={pattern} onChange={e => setPattern(e.target.value)} placeholder="e.g. SG3" style={inputStyle(t)} /></Labelled>
        <Labelled t={t} label="It means">
          <select value={kind} onChange={e => setKind(e.target.value as AliasRule['kind'])} style={inputStyle(t)}>
            <option value="endpoint">An end point</option><option value="system">A cable system</option><option value="ignore">Nothing — ignore it</option>
          </select>
        </Labelled>
        {kind === 'system' && (
          <Labelled t={t} label="System">
            <select value={systemId} onChange={e => setSystemId(e.target.value)} style={inputStyle(t)}>
              <option value="">Choose…</option>{systems.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </Labelled>
        )}
      </div>
      {kind === 'endpoint' && (
        <EndpointPicker label="End point" value={endpoint} onChange={setEndpoint} nodes={nodes} sites={sites} onSiteCreated={() => undefined} />
      )}
      {error && <div style={{ fontSize: 12, color: t.red }}>⚠ {error}</div>}
      <button type="button" onClick={() => void add()} disabled={!ready} style={{ ...iconBtn(t, ready ? t.green : undefined), alignSelf: 'flex-start', opacity: ready ? 1 : 0.5 }}>Add rule</button>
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
      {st?.loaded && <div style={{ fontSize: 11.5, color: t.textFaint }}>Try the week-2 file under CRM import to see changed, absent, new and merged deals. Sales owners to type as your name: priya nair, daniel kwok, mei lin chen, tom walker, ana silva, kenji sato.</div>}
    </Section>
  )
}
