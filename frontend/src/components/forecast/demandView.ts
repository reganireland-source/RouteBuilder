/**
 * The demand view — the settings that decide WHAT demand is shown: units, bands
 * (firm / likely / speculative, plus optional won and watchlist), dates, service
 * type, and which deals (the slice). One object drives the Analytics charts AND the
 * core map in RouteForecaster mode, so the two always agree.
 */
import type { DealFilters, DemandBand } from '../../types'
import { EMPTY_FILTERS, dealQuery } from './forecastUi'
import type { UnitMode } from './forecastUi'

export type Mode = 'cumulative' | 'new'

export interface DemandViewFilters {
  unit: UnitMode
  mode: Mode
  from: string
  to: string
  bands: DemandBand[]
  includeWon: boolean
  /** Manual signals kept off the firm forecast (the watchlist), shown as upside. */
  includeWatchlist: boolean
  serviceType: '' | 'lit' | 'fibre' | 'spectrum'
  commercial: '' | 'lease' | 'iru'
  assumeSites: string[]
  assumeCables: string[]
  /** The deals these charts cover: the same filters as the Deals list. */
  slice: DealFilters
  sliceKey: string
}

export const DEFAULT_DEMAND_VIEW: DemandViewFilters = {
  unit: 'separate', mode: 'cumulative', from: '', to: '', bands: ['firm', 'likely', 'speculative'], includeWon: false, includeWatchlist: false,
  serviceType: '', commercial: '', assumeSites: [], assumeCables: [], slice: EMPTY_FILTERS, sliceKey: '',
}

/** The bands to ask for: the ticked ones plus the optional won and watchlist views. */
export function bandList(f: DemandViewFilters): string {
  return [...f.bands, ...(f.includeWon ? ['won'] : []), ...(f.includeWatchlist ? ['watchlist'] : [])].join(',')
}

export function demandQuery(f: DemandViewFilters, extra: Record<string, string | number | undefined> = {}, whatIf = false): string {
  const p = new URLSearchParams()
  if (f.from) p.set('from', f.from)
  if (f.to) p.set('to', f.to)
  p.set('bands', bandList(f))
  if (f.includeWon) p.set('include_won', 'true')
  if (f.includeWatchlist) p.set('include_watchlist', 'true')
  if (f.serviceType) p.set('service_type', f.serviceType)
  if (f.commercial) p.set('commercial', f.commercial)
  if (whatIf && f.assumeSites.length) p.set('assume_sites', f.assumeSites.join(','))
  if (whatIf && f.assumeCables.length) p.set('assume_cables', f.assumeCables.join(','))
  for (const [k, v] of Object.entries(extra)) if (v !== undefined && v !== '') p.set(k, String(v))
  // The slice: same parameters as the Deals list (scope is not a slice).
  new URLSearchParams(dealQuery({ ...f.slice, scope: 'all' })).forEach((v, k) => p.append(k, v))
  return p.toString()
}
