/**
 * Step 4 — Review: a last read of the cable, what the server's checks found (errors block publishing; warnings do not)
 * and the Publish button. In a Cable Review the warnings are also the checklist of gaps to close.
 */
import { useState } from 'react'
import type { CheckResult, Issue, PublishResult, WizardDoc, WizardStepId } from '../../types'
import { STEPS } from '../../utils/cableWizard'
import { CableFacts, LandingList, SegmentList } from './ReviewSummary'
import type { StepProps } from './StepCable'
import { Check, Notice, Section, useWizStyles } from './wizardUi'

export interface CheckState { data: CheckResult | null; error: string | null; loading: boolean }
export interface PublishFailure { message: string; errors: Issue[]; warnings: Issue[] }

const stepLabel = (s: WizardStepId): string => STEPS.find(x => x.id === s)?.label ?? s

function IssueRow({ issue, tone, onJump, tick }: { issue: Issue; tone: string; onJump: (s: WizardStepId) => void; tick?: { on: boolean; set: (v: boolean) => void } }) {
  const { t, btn } = useWizStyles()
  return (
    <li style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', padding: '6px 8px', borderRadius: 6, border: `1px solid ${tone}66`, background: t.bgInput }}>
      {tick && <input type="checkbox" checked={tick.on} onChange={e => tick.set(e.target.checked)} aria-label={`Done: ${issue.message}`} style={{ width: 18, height: 18 }} />}
      <span style={{ flex: 1, minWidth: 180, fontSize: 12.5, color: t.text, textDecoration: tick?.on ? 'line-through' : 'none' }}>{issue.message}</span>
      <button type="button" onClick={() => onJump(issue.step)} style={btn(tone)} aria-label={`Fix in ${stepLabel(issue.step)}: ${issue.message}`}>Fix in {stepLabel(issue.step)}</button>
    </li>
  )
}

function IssueGroup({ title, tone, issues, onJump, checklist }: { title: string; tone: string; issues: Issue[]; onJump: (s: WizardStepId) => void; checklist?: boolean }) {
  const [done, setDone] = useState<Record<string, boolean>>({})
  if (issues.length === 0) return null
  return (
    <Section title={`${title} · ${issues.length}`}>
      <ul style={{ margin: 0, padding: 0, listStyle: 'none', display: 'flex', flexDirection: 'column', gap: 6 }}>
        {issues.map((i, n) => <IssueRow key={`${i.message}-${n}`} issue={i} tone={tone} onJump={onJump} tick={checklist ? { on: !!done[i.message], set: v => setDone(p => ({ ...p, [i.message]: v })) } : undefined} />)}
      </ul>
    </Section>
  )
}

function Published({ doc, result, onDone }: { doc: WizardDoc; result: PublishResult; onDone: () => void }) {
  const { t, btn } = useWizStyles()
  const rows: [string, string[]][] = [['Landings created', result.created_nodes], ['Landings updated', result.updated_nodes], ['Segments created', result.created_segments], ['Segments updated', result.updated_segments]]
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12, maxWidth: 960 }}>
      <Notice tone="ok"><b>{doc.mode === 'review' ? 'Review saved' : 'Published'}: {result.system.name || result.system.id}</b>. The network lists are refreshed.</Notice>
      <Section title="What changed">
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 220px), 1fr))', gap: 10 }}>
          {rows.filter(([, ids]) => ids.length > 0).map(([label, ids]) => (
            <div key={label} style={{ fontSize: 12.5, color: t.text }}><b>{label}: {ids.length}</b><div style={{ fontSize: 11.5, color: t.textFaint, wordBreak: 'break-word' }}>{ids.join(', ')}</div></div>
          ))}
        </div>
      </Section>
      {result.warnings.length > 0 && (
        <Section title={`Still worth a look · ${result.warnings.length}`}>
          <ul style={{ margin: 0, paddingLeft: 18, fontSize: 12.5, color: t.textMuted }}>{result.warnings.map((w, i) => <li key={`${w.message}-${i}`}>{w.message}</li>)}</ul>
        </Section>
      )}
      <button type="button" data-autofocus onClick={onDone} style={{ ...btn(t.green), alignSelf: 'flex-start' }}>Done</button>
    </div>
  )
}

export function StepReview({ doc, update, check, failure, publishing, result, localErrors, onJump, onPublish, onDone }: StepProps & {
  check: CheckState; failure: PublishFailure | null; publishing: boolean; result: PublishResult | null; localErrors: Issue[]
  onJump: (s: WizardStepId) => void; onPublish: () => void; onDone: () => void
}) {
  const { t, btn } = useWizStyles()
  if (result) return <Published doc={doc} result={result} onDone={onDone} />
  const errors = failure?.errors.length ? failure.errors : (check.data?.errors ?? localErrors)
  const warnings = failure?.errors.length ? failure.warnings : (check.data?.warnings ?? [])
  const review = doc.mode === 'review'
  let blocked: string | null = null
  if (check.loading) blocked = 'Checking the cable…'
  else if (check.error) blocked = `The check could not run (${check.error}).`
  else if (errors.length > 0) blocked = `Fix ${errors.length} error${errors.length === 1 ? '' : 's'} to publish.`
  let publishLabel = review ? 'Save changes to the network' : 'Publish cable'
  if (publishing) publishLabel = 'Publishing…'
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12, maxWidth: 960 }}>
      {failure && <Notice tone="error">{failure.message}</Notice>}
      {check.error && !failure && <Notice tone="error">The server check failed: {check.error}</Notice>}
      <IssueGroup title="Errors (block publishing)" tone={t.red} issues={errors} onJump={onJump} />
      <IssueGroup title={review ? 'Review checklist' : 'Warnings'} tone={t.orange} issues={warnings} onJump={onJump} checklist={review} />
      {!check.loading && !check.error && errors.length === 0 && warnings.length === 0 && <Notice tone="ok">No errors or warnings.</Notice>}
      <CableFacts doc={doc} />
      <LandingList doc={doc} />
      <SegmentList doc={doc} />
      <Section title="Publish">
        <Check label="Mark nodes and segments verified" checked={doc.verify} onChange={v => update(d => ({ ...d, verify: v }))}
          hint="Sets the verification status to verified and today as the last verified date on every landing and segment this publishes." />
        <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
          <button type="button" disabled={!!blocked || publishing} onClick={onPublish}
            style={{ ...btn(blocked ? undefined : t.green), opacity: blocked ? 0.55 : 1 }}>{publishLabel}</button>
          {blocked && <span role="status" style={{ fontSize: 12, color: t.textMuted }}>{blocked}</span>}
        </div>
        <div style={{ fontSize: 11.5, color: t.textFaint }}>Publishing writes the cable, its new landings and its segments in one step. The server re-checks first and writes nothing if anything fails.</div>
      </Section>
    </div>
  )
}
