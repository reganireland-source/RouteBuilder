/**
 * demand/main.tsx — entry point of the RouteForecaster application (loaded by forecaster.html).
 *
 * RouteForecaster is a separate application in the RouteSuite, at the same level as RouteBuilder
 * (src/main.tsx). It sits behind the same sign-in (AuthProvider + AuthGate) and shares the
 * API client, the network reference data, the theme and the map component — but none of
 * RouteBuilder's route-design screens.
 */
import React from 'react'
import ReactDOM from 'react-dom/client'
import 'leaflet/dist/leaflet.css'
import { AuthGate } from '../components/AuthGate'
import { AuthProvider } from '../context/AuthContext'
import { SegmentHoverProvider } from '../context/SegmentHoverContext'
import { TooltipSettingsProvider } from '../context/TooltipSettingsContext'
import { DemandApp } from './DemandApp'

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <AuthProvider>
      <AuthGate>
        <SegmentHoverProvider>
          <TooltipSettingsProvider>
            <DemandApp />
          </TooltipSettingsProvider>
        </SegmentHoverProvider>
      </AuthGate>
    </AuthProvider>
  </React.StrictMode>
)
