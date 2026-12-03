/**
 * The notes RouteForecaster and RouteBuilder pass each other through sessionStorage (they are separate
 * pages of the suite, so a note and a link is the whole coupling):
 *
 *   rb.showRoute      RouteForecaster → RouteBuilder   "look at this circuit"          (demand/DemandApp.tsx, App.tsx)
 *   rb.demandReturn   kept in RouteBuilder         "the way back to RouteForecaster"   (components/ReturnToDemand.tsx)
 *   rb.addToSolution  RouteForecaster → RouteBuilder   "pick routes for this solution" (this file, AddToSolutionBar.tsx)
 *   rb.demandState    kept in RouteForecaster          "where you were"                (forecast/DemandShell.tsx)
 */
export const ADD_TO_SOLUTION_KEY = 'rb.addToSolution'

/** "Full select": the solution a RouteBuilder search should add its chosen routes to. */
export interface AddToSolutionNote {
  oppId: string
  dealName: string
  solutionId: string
  solutionName: string
  /** A protected solution needs a primary + protect path: only diverse-search pairs can be added. */
  protected: boolean
  /** The nodes to prefill the search with, and how the two ends read. */
  from: string
  to: string
  fromLabel: string
  toLabel: string
  /** Where "Back to RouteForecaster" goes. */
  back: string
}

export function readAddToSolution(): AddToSolutionNote | null {
  try {
    const raw = sessionStorage.getItem(ADD_TO_SOLUTION_KEY)
    return raw ? (JSON.parse(raw) as AddToSolutionNote) : null
  } catch { return null }
}

export function clearAddToSolution(): void {
  try { sessionStorage.removeItem(ADD_TO_SOLUTION_KEY) } catch { /* private mode */ }
}
