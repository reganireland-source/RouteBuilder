// The ownership and margin badges RouteBuilder shows on a route, for a circuit option in RouteForecaster (the option finder's results and a
// solution's saved options). They are RouteBuilder's own badges (components/RouteBadges.tsx), so green means good here as it does there:
// ON-NET is green, OFF-NET red, MIXED orange; margin is green from 7.5, orange from 4.5, red below.
// Ownership needs the list of on-net ownership types from the Config. Until that has loaded (or if it is empty) the ownership badge is left off,
// because every route would otherwise read as off-net. The margin badge needs no setting. A route with no wet segment shows neither of the margin
// score but reads as on-net, as in RouteBuilder.
import type { CableSystem, Route } from '../../types'
import { MarginBadge, NetBadge, computeRouteMargin } from '../RouteBadges'

export function OptionBadges({ route, systemsById, onNetSet }: { route: Route; systemsById: Record<string, CableSystem>; onNetSet?: Set<string> }) {
  const margin = computeRouteMargin(route, systemsById)
  const showNet = !!onNetSet && onNetSet.size > 0
  if (!showNet && margin == null) return null
  return (
    <span style={{ display: 'inline-flex', gap: 5, alignItems: 'center', flexWrap: 'wrap' }}>
      {showNet && <NetBadge route={route} onNetSet={onNetSet} />}
      <MarginBadge margin={margin} />
    </span>
  )
}
