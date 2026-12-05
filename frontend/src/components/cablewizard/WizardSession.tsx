/**
 * WizardSession — one run through the wizard: loads the blank cable, the stored draft or the review, then walks the four
 * steps. The draft is kept on the server as you go (useDraftSync); the server's /check runs on entering Review and again
 * inside publish.
 */
import { useCallback, useState } from 'react'
import { api, WizardPublishError } from '../../api/client'
import type { Issue, PublishResult, WizardDoc, WizardStepId } from '../../types'
import {
  STEPS, blankDoc, countByStep, docTitle, normaliseDoc, precheck, sessionFromDraft, stepIndex, stepProblem,
  type WizardSession as Session, type WizardStart,
} from '../../utils/cableWizard'
import { errText } from '../forecast/forecastUi'
import { useFetch } from '../forecast/useFetch'
import { StepCable, type StepProps } from './StepCable'
import { StepLandings } from './StepLandings'
import { StepReview, type CheckState, type PublishFailure } from './StepReview'
import { StepSegments } from './StepSegments'
import type { WizardData } from './useWizardData'
import { useDraftSync, type DraftSync } from './useDraftSync'
import { Body, Footer, SaveLine, Stepper, ViewHeader } from './WizardChrome'
import { Notice, useWizStyles } from './wizardUi'

async function loadSession(start: WizardStart): Promise<Session> {
  if (start.kind === 'blank') return { draftId: null, doc: blankDoc('new'), step: 'cable' }
  if (start.kind === 'draft') return sessionFromDraft(await api.getCableDraft(start.id))
  const doc = normaliseDoc(await api.cableWizardFromSystem(start.systemId), 'review')
  return sessionFromDraft(await api.startCableReview(start.systemId, { ...doc, mode: 'review', verify: true }, 'cable'))
}

/** The server's verdict on the document, fetched while the Review step is open. */
function useServerCheck(doc: WizardDoc, active: boolean): CheckState {
  const key = JSON.stringify({ ...doc, verify: false })
  const { data, error, loading } = useFetch(active ? () => api.cableWizardCheck(doc) : null, [key, active])
  return { data, error, loading }
}

const NEXT_LABEL: Record<WizardStepId, string> = { cable: 'Next: Landings', landings: 'Next: Segments', segments: 'Next: Review', review: '' }

/** Publish the stored draft: save it first, then publish; a 422 becomes `failure` (the server's issues), success becomes `result`. */
function usePublish(sync: DraftSync, onPublished: (r: PublishResult) => void) {
  const [publishing, setPublishing] = useState(false)
  const [failure, setFailure] = useState<PublishFailure | null>(null)
  const [result, setResult] = useState<PublishResult | null>(null)
  const publish = () => {
    setPublishing(true); setFailure(null)
    const run = async () => {
      const id = await sync.flush()
      if (!id) throw new Error('The draft could not be saved, so it was not published. Check your connection and try again.')
      const r = await api.publishCableDraft(id)
      sync.stop(); setResult(r); onPublished(r)
    }
    run()
      .catch(e => setFailure(e instanceof WizardPublishError
        ? { message: 'The server found problems and wrote nothing. Fix them and publish again.', errors: e.errors, warnings: e.warnings }
        : { message: errText(e), errors: [], warnings: [] }))
      .finally(() => setPublishing(false))
  }
  return { publishing, failure, setFailure, result, publish }
}

export function WizardSession({ start, data, onBack, onFinish, onClose, onPublished }: {
  start: WizardStart; data: WizardData; onBack: () => void; onFinish: () => void; onClose?: () => void; onPublished: (r: PublishResult) => void
}) {
  const { t } = useWizStyles()
  const { data: session, error } = useFetch(() => loadSession(start), [JSON.stringify(start)])
  if (error) {
    return (
      <>
        <ViewHeader title="Cable Wizard" onBack={onBack} onClose={onClose} />
        <Body focusKey="error"><Notice tone="error">Could not open it: {error}</Notice></Body>
      </>
    )
  }
  if (!session) return (<><ViewHeader title="Cable Wizard" onClose={onClose} /><Body focusKey="loading"><div style={{ fontSize: 12, color: t.textFaint }}>Opening…</div></Body></>)
  return <WizardBody key={session.draftId ?? 'blank'} session={session} data={data} onBack={onBack} onFinish={onFinish} onClose={onClose} onPublished={onPublished} />
}

function StepView({ step, props, data, children }: { step: WizardStepId; props: StepProps; data: WizardData; children: React.ReactNode }) {
  if (step === 'cable') return <StepCable {...props} canNda={data.canNda} />
  if (step === 'landings') return <StepLandings {...props} nodes={data.nodes} net={data.net} />
  if (step === 'segments') return <StepSegments {...props} net={data.net} />
  return <>{children}</>
}

function NavFooter({ step, problem, sync, onGo, onDiscard }: { step: WizardStepId; problem: string | null; sync: DraftSync; onGo: (s: WizardStepId) => void; onDiscard: () => void }) {
  const { t, btn } = useWizStyles()
  const next = STEPS[stepIndex(step) + 1]
  const first = step === 'cable'
  return (
    <Footer problem={step === 'review' ? null : problem}>
      <button type="button" onClick={() => onGo(STEPS[stepIndex(step) - 1].id)} disabled={first} style={{ ...btn(), opacity: first ? 0.5 : 1 }}>← Back</button>
      <SaveLine sync={sync} />
      <span style={{ flex: 1 }} />
      <button type="button" onClick={() => void sync.flush()} style={btn()}>Save draft</button>
      <button type="button" onClick={onDiscard} style={btn(t.red)}>Discard draft</button>
      {next && <button type="button" onClick={() => onGo(next.id)} disabled={!!problem} style={{ ...btn(problem ? undefined : t.blue), opacity: problem ? 0.55 : 1 }}>{NEXT_LABEL[step]} →</button>}
    </Footer>
  )
}

function WizardBody({ session, data, onBack, onFinish, onClose, onPublished }: {
  session: Session; data: WizardData; onBack: () => void; onFinish: () => void; onClose?: () => void; onPublished: (r: PublishResult) => void
}) {
  const [doc, setDoc] = useState<WizardDoc>(session.doc)
  const [step, setStep] = useState<WizardStepId>(session.step)
  const update = useCallback((fn: (d: WizardDoc) => WizardDoc) => setDoc(fn), [])
  const sync = useDraftSync(session, doc, step)
  const { publishing, failure, setFailure, result, publish } = usePublish(sync, onPublished)
  const ctx = { net: data.net, canNda: data.canNda }
  const local = precheck(doc, ctx)
  const check = useServerCheck(doc, step === 'review' && !result)
  const review = doc.mode === 'review'

  const counts = countByStep(step === 'review' && check.data ? [...check.data.errors] : local)
  const canGo = (s: WizardStepId) => STEPS.slice(0, stepIndex(s)).every(x => !stepProblem(doc, x.id, ctx))
  const go = (s: WizardStepId) => { setFailure(null); setStep(s) }
  const problem = stepProblem(doc, step, ctx)
  const mine = (i: Issue) => i.step === step

  const discard = async () => {
    if (!window.confirm('Discard this draft? What you entered is deleted from the server.')) return
    try { await sync.discard(); onBack() } catch (e) { setFailure({ message: errText(e), errors: [], warnings: [] }) }
  }
  const leave = async () => { await sync.flush(); onBack() }

  const props = { doc, update, issues: local.filter(mine) }
  const reviewEl = (
    <StepReview doc={doc} update={update} issues={[]} check={check} failure={failure} publishing={publishing} result={result} localErrors={local}
      onJump={go} onPublish={publish} onDone={onFinish} />
  )
  return (
    <>
      <ViewHeader title={review ? `Cable Review · ${docTitle(doc)}` : `New cable · ${docTitle(doc)}`} subtitle={review ? 'Check what the network holds, fill the gaps, then mark it verified.' : 'Cable, landings, segments, review. Saved as a draft as you go.'}
        onBack={result ? undefined : () => void leave()} onClose={onClose} />
      {!result && <Stepper step={step} counts={counts} canGo={canGo} onGo={go} />}
      <Body focusKey={`${step}-${result ? 'done' : 'open'}`}>
        <StepView step={step} props={props} data={data}>{reviewEl}</StepView>
      </Body>
      {!result && <NavFooter step={step} problem={problem} sync={sync} onGo={go} onDiscard={() => void discard()} />}
    </>
  )
}
