// The "future build" badge: RouteBuilder's sign that a segment (or a route over it) has a capacity upgrade scheduled. It is deliberately quiet,
// a dashed blue pill beside the capacity, because the capacity is not there yet and none of it can be used: the route search still uses Free
// today. "+4 T 2027-Q3" is the next upgrade; hover for every upgrade, what is reserved and what is sellable. A build whose quarter has passed
// shows in orange as due (the capacity file should carry it by now).
import type { Route } from '../types'
import { useFutureBuilds } from '../context/FutureBuildsContext'
import { formatTbps } from '../utils/capacity'
import { useTheme } from '../theme'
import type { FutureBuild } from '../types'

// One line of the hover text for a build.
function line(b: FutureBuild): string {
  const reserved = b.reserved_capacity_t > 0 ? ' (' + formatTbps(b.reserved_capacity_t) + ' reserved, ' + formatTbps(b.sellable_t) + ' sellable)' : ''
  const due = b.status === 'due' ? ' — due, not in the capacity file yet' : ''
  return b.timeframe + ': +' + formatTbps(b.build_capacity_t) + reserved + due
}

function Pill({ color, dashed, text, title }: { color: string; dashed: boolean; text: string; title: string }) {
  return (
    <span title={title} style={{ fontSize: 10, fontWeight: 700, padding: '2px 6px', borderRadius: 3, letterSpacing: '0.04em', whiteSpace: 'nowrap', cursor: 'help',
      background: color + '18', color, border: `1px ${dashed ? 'dashed' : 'solid'} ${color}88` }}>
      {text}
    </span>
  )
}

// The pill for a list of builds: the next scheduled one, else "due" when only past ones remain. Nothing for no builds.
function BuildPill({ builds, where }: { builds: FutureBuild[]; where: string }) {
  const t = useTheme()
  if (builds.length === 0) return null
  const next = builds.find(b => b.status === 'scheduled')
  const title = 'Future build capacity ' + where + '. Not built yet, so none of it can be used and route search still uses Free capacity today.\n' + builds.map(line).join('\n')
  if (!next) return <Pill color={t.orange} dashed={false} text={`BUILD DUE ${builds[0].timeframe}`} title={title} />
  const more = builds.filter(b => b.status === 'scheduled').length - 1
  const extra = more > 0 ? ' +' + more : ''
  return <Pill color={t.blue} dashed text={'+' + formatTbps(next.build_capacity_t) + ' ' + next.timeframe + extra} title={title} />
}

/** The badge for one segment. */
export function SegmentBuildBadge({ segmentId }: { segmentId: string }) {
  const builds = useFutureBuilds()[segmentId] ?? []
  return <BuildPill builds={builds} where="on this segment" />
}

/** The badge for a route: every scheduled upgrade on the segments it uses, earliest first. */
export function RouteBuildBadge({ route }: { route: Route }) {
  const all = useFutureBuilds()
  const builds = [...new Set(route.segments.map(s => s.segment_id))].flatMap(id => all[id] ?? [])
    .sort((a, b) => a.quarter.localeCompare(b.quarter) || a.timeframe.localeCompare(b.timeframe))
  return <BuildPill builds={builds} where="on segments of this route" />
}
