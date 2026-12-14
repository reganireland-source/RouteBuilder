// The Alias rules page of the forecast workspace (it used to be a block at the bottom of Settings).
// Alias rules teach the Enrichment Wizard (and auto-enrichment) the words your CRM uses. A rule says
// "when the text says X, it means this end point / this cable system / nothing at all". Anyone with a role can add a rule;
// a rule can be deleted by its creator, or by Forecasting and InfraDev NDA.
import { useEffect, useState } from 'react'
import { api } from '../../api/client'
import type { AliasRule, CableNode, CableSystem, ForecastEndpoint, ForecastViewer, TargetSite } from '../../types'
import { useTheme } from '../../theme'
import { useNarrow } from './narrow'
import { iconBtn, inputStyle, scrollerStyle } from '../fullViewChrome'
import { EndpointPicker } from './EndpointPicker'
import { endpointLabel, errText } from './forecastUi'
import { Labelled, Section } from './SettingsTab'

type T = ReturnType<typeof useTheme>

export function AliasRulesTab({ viewer, nodes, sites, systems }: { viewer: ForecastViewer; nodes: CableNode[]; sites: TargetSite[]; systems: CableSystem[] }) {
  const t = useTheme()
  const phone = useNarrow()
  return (
    <div style={scrollerStyle(phone)}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 18, maxWidth: 900 }}>
        <AliasRules t={t} viewer={viewer} nodes={nodes} sites={sites} systems={systems} />
      </div>
    </div>
  )
}

// How a rule's result is written in the list: the end point's label, "system SYSTEM-ID", or "ignore".
function aliasTarget(r: AliasRule, nodesById: Record<string, CableNode>, sitesById: Record<string, TargetSite>): string {
  if (r.kind === 'endpoint') return endpointLabel(r.endpoint, nodesById, sitesById)
  return r.kind === 'system' ? 'system ' + r.system_id : 'ignore'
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
    <Section t={t} title="What the CRM wording means" hint="Teach the Enrichment Wizard what your CRM's wording means. Taught matches count as high confidence.">
      <div style={{ display: 'flex', flexDirection: 'column', border: `1px solid ${t.border}`, borderRadius: 8, overflow: 'hidden' }}>
        {rules.length === 0 && <div style={{ fontSize: 12, color: t.textFaint, padding: '8px 10px' }}>No rules yet.</div>}
        {rules.map((r, i) => (
          // One row per rule: the words, what they mean, who taught it, and Delete right beside them (not at the far edge of the page).
          <div key={r.id} style={{ display: 'grid', gridTemplateColumns: 'minmax(110px, 1fr) minmax(160px, 2fr) minmax(90px, 1fr) 64px', gap: 10, alignItems: 'center', padding: '5px 10px', fontSize: 12, color: t.text, borderTop: i ? `1px solid ${t.border}` : 'none' }}>
            <code style={{ color: t.blue, overflowWrap: 'anywhere' }}>“{r.pattern}”</code>
            <span style={{ color: t.textMuted, overflowWrap: 'anywhere' }}>→ {aliasTarget(r, nodesById, sitesById)}</span>
            <span style={{ color: t.textFaint, fontSize: 11 }}>{r.created_by}</span>
            {(seesAll || r.created_by === viewer.user)
              ? <button type="button" onClick={() => void remove(r.id)} style={{ ...iconBtn(t), padding: '2px 8px' }}>Delete</button>
              : <span />}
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
