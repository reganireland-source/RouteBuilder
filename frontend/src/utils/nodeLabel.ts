/**
 * utils/nodeLabel.ts — one place for how a node is written out in the UI.
 *
 * A node's 4-alpha code (SYD1, PALI, CHCC…) is its unique identifier — two
 * sites can share a city or a similar name, but never a code. So anywhere a
 * node is named in a data/reference view it's written code-first:
 *
 *     PALI - Pali Cable Station
 *
 * Use `nodeLabel` when you have the node, `nodeLabelById` when you only have
 * the id and a lookup (it degrades to the bare id for an unknown node, which
 * is still the identifier and so still useful).
 */
import type { CableNode } from '../types'

export function nodeLabel(node: Pick<CableNode, 'id' | 'name'> | undefined | null, fallbackId?: string): string {
  if (!node) return fallbackId ?? '—'
  return node.name ? `${node.id} - ${node.name}` : node.id
}

export function nodeLabelById(id: string, nodesById: Record<string, Pick<CableNode, 'id' | 'name'>>): string {
  return nodeLabel(nodesById[id], id)
}

/**
 * `codeLabel` is the same "CODE - Name" for places where you hold the id and name as plain strings (a PoP, landing station or Target Site
 * from the API) and not a node object. It matches `node_label` in the backend (forecast/places.py), so a label reads the same whether the
 * server or the browser wrote it. A node hidden behind an NDA has an opaque id ("nda-3fa9...") that means nothing to a reader, so it keeps
 * just its generic name ("NDA landing"). With no name, the code stands alone.
 */
export function codeLabel(id: string | null | undefined, name: string | null | undefined): string {
  const code = (id ?? '').trim()
  const label = (name ?? '').trim()
  if (!code || code.startsWith('nda-')) return label || code
  return label && label !== code ? `${code} - ${label}` : code
}

/** The name part of a label: "PER1 - Perth" -> "Perth". A label with no code in front of it (a city, "Tokyo (city)") comes back whole. */
export function labelName(label: string): string {
  const i = label.indexOf(' - ')
  return i >= 0 ? label.slice(i + 3) : label
}
