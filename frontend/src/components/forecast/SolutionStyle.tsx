/**
 * How a solution and its circuits are told apart on the deal's map and in its cards.
 *
 *   solution   one colour (a fixed set of eight that stay apart on the map's tiles)
 *   circuit    that colour, plus a line pattern — solid, dashed, dotted, dash-dot — so two options of the same
 *              solution can be told apart; a protect path is drawn in the same pattern, lighter.
 *
 * The same swatches appear in the map's legend and beside each solution and circuit in the cards.
 */
// Where it sits: SolutionCard (the cards on a deal) and SolutionsMap (the still map of a deal) both
// use these, so a solution is the same colour in both places (BR-57).
// Idea: colour tells you which solution, the line pattern tells you which option inside it. Colour
// alone would not separate two options of one solution.
import type { useTheme } from '../../theme'
import { isLight } from './charts'

type T = ReturnType<typeof useTheme>

// Eight colours, picked so they stay apart on the map's tiles. There is a darker-background set and
// a lighter-background set.
const COLORS = {
  dark: ['#338ced', '#e76624', '#00a888', '#d9a21b', '#a584f0', '#e0508f', '#5cc8f0', '#8fcf4a'],
  light: ['#257de0', '#d9581a', '#00987a', '#b87f00', '#7552d4', '#c7336f', '#0e8ab8', '#5d9a1c'],
}

// The i-th solution's colour. After eight it wraps round and repeats.
export function solutionColor(t: T, i: number): string {
  const set = COLORS[isLight(t) ? 'light' : 'dark']
  return set[i % set.length]
}

export interface CircuitPattern { name: string; dash?: string; round: boolean }

// The dash settings for each pattern. `round` is for the dotted ones, where round line ends make
// the dots look like dots.
export const CIRCUIT_PATTERNS: CircuitPattern[] = [
  { name: 'solid', round: false },
  { name: 'dashed', dash: '11 7', round: false },
  { name: 'dotted', dash: '1 7', round: true },
  { name: 'dash-dot', dash: '12 6 1 6', round: true },
]

// The j-th option of a solution gets the j-th pattern, wrapping round after four.
export const patternFor = (j: number): CircuitPattern => CIRCUIT_PATTERNS[j % CIRCUIT_PATTERNS.length]

/** Circuits are drawn side by side in lanes (see SolutionsMap), so options that share a route sit next to each other. */
export const CIRCUIT_WEIGHT = 3.6
export const LANE_PX = 4.6

/** A short sample of a line, for legends. */
export function LineSample({ color, pattern, protect = false, width = 34 }: { color: string; pattern: CircuitPattern; protect?: boolean; width?: number }) {
  return (
    <svg aria-hidden width={width} height={10} viewBox={`0 0 ${width} 10`} style={{ flexShrink: 0 }}>
      <line x1={2} x2={width - 2} y1={5} y2={5} stroke={color} strokeWidth={3} strokeDasharray={pattern.dash} strokeLinecap={pattern.round ? 'round' : 'butt'} opacity={protect ? 0.55 : 1} />
    </svg>
  )
}

export function SolutionSwatch({ color }: { color: string }) {
  return <span aria-hidden style={{ width: 11, height: 11, borderRadius: 3, background: color, flexShrink: 0, display: 'inline-block' }} />
}
