/** Colour contrast helpers (WCAG 2.x relative luminance), used to keep small text readable in every theme. */

function parse(hex: string): [number, number, number] | null {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex.trim())
  if (!m) return null
  const h = m[1].length === 3 ? m[1].split('').map(c => c + c).join('') : m[1]
  return [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16)) as [number, number, number]
}

function luminance([r, g, b]: [number, number, number]): number {
  const f = (v: number) => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4 }
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b)
}

export function contrastRatio(a: string, b: string): number | null {
  const pa = parse(a), pb = parse(b)
  if (!pa || !pb) return null
  const la = luminance(pa), lb = luminance(pb)
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05)
}

/** `color` nudged lighter (on a dark surface) or darker (on a light one) until it reads at `min`:1 on `bg`. */
export function readable(color: string, bg: string, min = 4.5): string {
  const c = parse(color), b = parse(bg)
  if (!c || !b) return color
  const toward = luminance(b) < 0.4 ? 255 : 0
  let out = c
  for (let i = 0; i < 12; i++) {
    const hex = '#' + out.map(v => v.toString(16).padStart(2, '0')).join('')
    if ((contrastRatio(hex, bg) ?? min) >= min) return hex
    out = out.map(v => Math.round(v + (toward - v) * 0.12)) as [number, number, number]
  }
  return '#' + out.map(v => v.toString(16).padStart(2, '0')).join('')
}

/** The text colour for writing ON a solid `fill`: white or near-black, whichever reads better (a dark green fill wants white). */
export function onFill(fill: string): string {
  const dark = '#04121f', light = '#ffffff'
  return (contrastRatio(light, fill) ?? 0) >= (contrastRatio(dark, fill) ?? 0) ? light : dark
}
