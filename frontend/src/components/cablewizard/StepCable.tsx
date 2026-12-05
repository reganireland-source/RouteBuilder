/**
 * Step 1 — the cable itself: its type (which sets the default rights of every segment), identity and lifecycle.
 */
import type { EolStatus, Issue, Ownership, RfsStatus, WizardCableType, WizardDoc, WizardSystem } from '../../types'
import { CABLE_TYPES, CONTRACTED_RIGHTS, OWNERSHIP_LABEL, cleanId, ID_MAX, patchSystem } from '../../utils/cableWizard'
import { Section, Field, FORM_GRID, ListField, NumField, Notice, SelectField, useWizStyles, type Opt } from './wizardUi'

export interface StepProps {
  doc: WizardDoc
  update: (fn: (d: WizardDoc) => WizardDoc) => void
  issues: Issue[]
}

const RFS: Opt<RfsStatus>[] = [{ value: 'in_service', label: 'In service' }, { value: 'planned', label: 'Planned' }]
const EOL: Opt<EolStatus>[] = [{ value: 'active', label: 'Active' }, { value: 'eol', label: 'End of life' }]
const RIGHTS: Opt<Ownership>[] = CONTRACTED_RIGHTS.map(r => ({ value: r, label: OWNERSHIP_LABEL[r] }))

const errOf = (issues: Issue[], field: string): string | null => issues.find(i => i.field === field)?.message ?? null

function TypeCards({ value, canNda, onPick }: { value: WizardCableType; canNda: boolean; onPick: (t: WizardCableType) => void }) {
  const { t, phone } = useWizStyles()
  const color: Record<WizardCableType, string> = { contracted: t.green, leasable: t.yellow, prospective: t.orange, nda: t.pink }
  return (
    <div role="radiogroup" aria-label="Cable type" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 210px), 1fr))', gap: 10 }}>
      {CABLE_TYPES.map(c => {
        const on = c.id === value
        const off = c.id === 'nda' && !canNda
        return (
          <button key={c.id} type="button" role="radio" aria-checked={on} aria-disabled={off} data-autofocus={on ? '' : undefined} disabled={off} onClick={() => onPick(c.id)}
            style={{ textAlign: 'left', padding: phone ? 14 : 10, borderRadius: 8, cursor: off ? 'not-allowed' : 'pointer', fontFamily: 'inherit', minHeight: phone ? 72 : undefined,
              border: `${on ? 2 : 1}px solid ${on ? color[c.id] : t.border}`, background: on ? `${color[c.id]}18` : t.bgInput, color: t.text, opacity: off ? 0.55 : 1 }}>
            <div style={{ fontSize: phone ? 15 : 13, fontWeight: 700, color: on ? color[c.id] : t.text }}>{c.label}</div>
            <div style={{ fontSize: phone ? 13 : 11.5, color: t.textMuted, marginTop: 3, lineHeight: 1.4 }}>
              {off ? 'Needs InfraDev NDA. Ask for the InfraDev NDA role to build a confidential cable.' : c.hint}
            </div>
          </button>
        )
      })}
    </div>
  )
}

function Lifecycle({ sys, patch, issues }: { sys: WizardSystem; patch: (p: Partial<WizardSystem>) => void; issues: Issue[] }) {
  return (
    <Section title="Lifecycle">
      <div style={FORM_GRID}>
        <SelectField label="Ready for service" value={sys.rfs_status} options={RFS} onChange={v => patch({ rfs_status: v })} />
        {sys.rfs_status === 'planned' && <Field label="RFS quarter *" value={sys.rfs_quarter ?? ''} onChange={v => patch({ rfs_quarter: v.toUpperCase() })} placeholder="2028-Q2" mono error={errOf(issues, 'rfs_quarter')} />}
        <SelectField label="End of life" value={sys.eol_status} options={EOL} onChange={v => patch({ eol_status: v })} />
        {sys.eol_status === 'eol' && <Field label="EOL quarter *" value={sys.eol_quarter ?? ''} onChange={v => patch({ eol_quarter: v.toUpperCase() })} placeholder="2045-Q4" mono error={errOf(issues, 'eol_quarter')} />}
      </div>
    </Section>
  )
}

export function StepCable({ doc, update, issues, canNda }: StepProps & { canNda: boolean }) {
  const { t } = useWizStyles()
  const sys = doc.system
  const review = doc.mode === 'review'
  const patch = (p: Partial<WizardSystem>) => update(d => patchSystem(d, p))
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12, maxWidth: 960 }}>
      <Section title="Cable type">
        <TypeCards value={sys.cable_type} canNda={canNda || sys.cable_type === 'nda'} onPick={t => patch({ cable_type: t })} />
        {sys.cable_type === 'contracted' && (
          <div style={{ ...FORM_GRID, maxWidth: 420 }}>
            <SelectField label="Contracted right" value={sys.default_ownership} options={RIGHTS} onChange={v => patch({ default_ownership: v })}
              hint="Every segment starts with this right; you can override it per segment." />
          </div>
        )}
        {sys.cable_type !== 'contracted' && <div style={{ fontSize: 12, color: t.textMuted }}>Segments start with <b style={{ color: t.text }}>{OWNERSHIP_LABEL[sys.default_ownership]}</b>; you can override it per segment.</div>}
        {sys.cable_type === 'nda' && <Notice tone="info">An InfraDev NDA cable and its new landings are hidden from everyone without InfraDev NDA. Nobody else sees the draft.</Notice>}
      </Section>
      <Section title="Identity">
        <div style={FORM_GRID}>
          <Field label="Cable id *" value={sys.id} onChange={v => patch({ id: cleanId(v, ID_MAX.system) })} placeholder="TGX" mono disabled={review} maxLength={ID_MAX.system}
            hint={review ? 'The id of an existing cable cannot change.' : 'Letters and digits, up to 15; used to name its segments.'} error={errOf(issues, 'id')} />
          <Field label="Name *" value={sys.name} onChange={v => patch({ name: v })} placeholder="Trans-Tasman Express" error={errOf(issues, 'name')} />
          {sys.cable_type === 'nda' && (
            <Field label="Code name *" value={sys.code_name ?? ''} onChange={v => patch({ code_name: v })} placeholder="Project Falcon"
              hint="How everyone else will see the demand on it." error={errOf(issues, 'code_name')} />
          )}
          <Field label="Description" value={sys.description} onChange={v => patch({ description: v })} wide placeholder="What it is and where it runs" />
        </div>
      </Section>
      <Lifecycle sys={sys} patch={patch} issues={issues} />
      <Section title="Capacity and ownership">
        <div style={FORM_GRID}>
          <NumField label="Fibre pairs" value={sys.fiber_pair_count} onChange={v => patch({ fiber_pair_count: v })} nullable placeholder="8" error={errOf(issues, 'fiber_pair_count')} />
          <NumField label="Design capacity / pair (Tbps)" value={sys.design_capacity_per_fp_t} onChange={v => patch({ design_capacity_per_fp_t: v })} nullable placeholder="20" error={errOf(issues, 'design_capacity_per_fp_t')} />
          <NumField label="Margin (1–10)" value={sys.margin} onChange={v => patch({ margin: v })} nullable placeholder="optional" />
          <ListField label="Consortium owners" value={sys.consortium_owners} onChange={v => patch({ consortium_owners: v })} placeholder="Telco A, Telco B" wide hint="Comma-separated." />
        </div>
      </Section>
    </div>
  )
}
