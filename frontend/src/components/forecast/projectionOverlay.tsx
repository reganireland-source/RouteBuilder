/** The Projection overlay's shared pieces: the on/off switch with its one-line explanation, and the data ready for a StackedBars. */
// Where it sits: AnalyticsTab and DashboardTab both put the Projection switch under their bars and
// pass `overlayOf(...)` to the chart. The simulation itself runs on the server (BR-88, backend
// projection.py): it wins or loses each deal as a whole at its probability and may slip wins by a
// quarter or two. We only draw the result.
// Idea: the bars add up probability-weighted demand, which hides that one big deal is either in or
// out. The band shows what could actually land.
import type { DemandMetric, DemandProjection } from '../../types'
import { useTheme } from '../../theme'
import { projectionColor } from './charts'
import type { ProjectionOverlay } from './charts'
import type { Mode } from './demandView'
import { PixelLoader } from './PixelLoader'

type T = ReturnType<typeof useTheme>

/** The projection of one metric in the bars' mode, ready to draw: percentile labels from the settings that produced it. */
// The P10 / P90 labels are read from the run itself (they are settings), not written in here.
export function overlayOf(p: DemandProjection | null, metric: DemandMetric, mode: Mode): ProjectionOverlay | null {
  const band = p?.series[metric]?.[mode]
  if (!p || !band) return null
  return { label: 'Expected', lowLabel: `P${Math.round(p.low * 100)}`, highLabel: `P${Math.round(p.high * 100)}`, low: band.low, mean: band.mean, high: band.high }
}

// The checkbox and one line saying what the overlay means. The line is only shown when the switch
// is on.
export function ProjectionToggle({ t, on, onChange, p, loading }: { t: T; on: boolean; onChange: (v: boolean) => void; p: DemandProjection | null; loading: boolean }) {
  const color = projectionColor(t)
  let note: React.ReactNode = loading ? <PixelLoader size="sm" label="Simulating…" /> : ''
  if (p) note = `${p.runs.toLocaleString()} simulated outcomes: every deal is won or lost as a whole, ${Math.round(p.slip * 100)}% of wins land 1–2 quarters late. Line = expected; band = P${Math.round(p.low * 100)}–P${Math.round(p.high * 100)}. Tune in Settings.`
  return (
    <div style={{ marginTop: 6 }}>
      <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, fontWeight: 700, color: on ? color : t.textMuted, cursor: 'pointer' }}>
        <input type="checkbox" checked={on} onChange={e => onChange(e.target.checked)} /> Projection
      </label>
      {on && note && <div style={{ fontSize: 11, color: t.textFaint, marginTop: 2 }}>{note}</div>}
    </div>
  )
}
