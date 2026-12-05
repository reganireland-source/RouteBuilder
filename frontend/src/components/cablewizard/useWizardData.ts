/**
 * useWizardData — the network the wizard works against (nodes, segments, systems) and whether the viewer has InfraDev NDA.
 * Fetched by the wizard itself, after the identity headers are set, so an NDA viewer's confidential records are in it and a
 * publish is followed by a fresh read (`rev` bumps).
 */
import { api } from '../../api/client'
import type { CableNode, CableSegment, CableSystem } from '../../types'
import { netIndex, type NetIndex } from '../../utils/cableWizard'
import { useFetch } from '../forecast/useFetch'

export interface WizardData { nodes: CableNode[]; segments: CableSegment[]; systems: CableSystem[]; canNda: boolean; net: NetIndex }

async function load(): Promise<WizardData> {
  const [nodes, segments, systems, canNda] = await Promise.all([
    api.getNodes(), api.getSegments(), api.getSystems(),
    api.forecastMe().then(v => v.roles.includes('infradev_nda')).catch(() => false),
  ])
  return { nodes, segments, systems, canNda, net: netIndex(nodes, segments, systems) }
}

export const useWizardData = (rev: number) => useFetch<WizardData>(load, [rev])
