/**
 * CableWizard — build a new cable from scratch, or review an existing one: 1 Cable → 2 Landings → 3 Segments → 4 Review.
 * Spec: docs/demand-forecasting/DEMAND_FORECASTING_SPEC.md ("Cable Wizard"); API: backend app/api/cable_wizard.py.
 *
 * One component, two presentations (`variant`):
 *   'modal' — a dialog over whatever opened it (Reference Data, the Network Editor);
 *   'page'  — inline, filling the page it is placed in (RouteForecaster → Reference → Cable wizard).
 * It opens on the list of the viewer's drafts, or straight into a session when `initial` says so (a review of one cable).
 * It reads the network itself (nodes, segments, systems) and, after a publish, re-reads it and calls `onPublished` so the
 * host can refresh its own lists.
 */
import { useState } from 'react'
import type { PublishResult } from '../../types'
import type { WizardStart } from '../../utils/cableWizard'
import { useTheme } from '../../theme'
import { LayoutContext, backdropClose, backdropStyle, dialogStyle, useEscapeKey, useFullViewLayout } from '../fullViewChrome'
import { DraftList } from './DraftList'
import { useWizardData } from './useWizardData'
import { Body, ViewHeader } from './WizardChrome'
import { WizardSession } from './WizardSession'
import { Notice } from './wizardUi'

/** Above Reference Data (11000), below the confirm dialog (12500). */
const Z_MODAL = 11500

interface Host { modal: boolean; onClose?: () => void }

function Views({ host, start, setStart, rev, onPublished }: { host: Host; start: WizardStart | null; setStart: (s: WizardStart | null) => void; rev: number; onPublished: (r: PublishResult) => void }) {
  const t = useTheme()
  const { data, error } = useWizardData(rev)
  const close = host.modal ? host.onClose : undefined
  const toList = () => setStart(null)
  if (!data) {
    return (
      <>
        <ViewHeader title="Cable Wizard" onClose={close} />
        <Body focusKey="loading">{error ? <Notice tone="error">Could not load the network: {error}</Notice> : <div style={{ fontSize: 12, color: t.textFaint }}>Loading the network…</div>}</Body>
      </>
    )
  }
  if (start) return <WizardSession start={start} data={data} onBack={toList} onFinish={host.modal ? () => host.onClose?.() : toList} onClose={close} onPublished={onPublished} />
  return (
    <>
      <ViewHeader title="Cable Wizard" subtitle="Build a cable from scratch, or review one the network already holds." onClose={close} />
      <Body focusKey="list"><DraftList systems={data.systems} onStart={setStart} /></Body>
    </>
  )
}

export function CableWizard({ variant, initial, onClose, onPublished }: {
  variant: 'modal' | 'page'
  /** Open straight into this (e.g. a review of one cable) instead of the draft list. */
  initial?: WizardStart
  /** Closes the modal (the × and, in a modal, Done). */
  onClose?: () => void
  /** Called after a successful publish, so the host can refresh the network lists it holds. */
  onPublished?: (result: PublishResult) => void
}) {
  const t = useTheme()
  const layout = useFullViewLayout()
  const [rev, setRev] = useState(0)
  const [start, setStart] = useState<WizardStart | null>(initial ?? null)
  const modal = variant === 'modal'
  useEscapeKey(() => { if (modal && !start) onClose?.() })
  const views = <Views host={{ modal, onClose }} start={start} setStart={setStart} rev={rev} onPublished={r => { setRev(n => n + 1); onPublished?.(r) }} />
  return (
    <LayoutContext.Provider value={layout}>
      {modal ? (
        <div role="presentation" style={backdropStyle(layout.phone, Z_MODAL)} onClick={start ? undefined : backdropClose(() => onClose?.())}>
          <div role="dialog" aria-modal="true" aria-label="Cable Wizard" style={{ ...dialogStyle(t, layout.phone, 1100), height: layout.phone ? '100%' : '92vh', color: t.text }}>{views}</div>
        </div>
      ) : (
        <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', color: t.text, background: t.bgBase }}>{views}</div>
      )}
    </LayoutContext.Provider>
  )
}
