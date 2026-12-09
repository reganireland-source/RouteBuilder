/**
 * The frame of the Analytics page: two clearly different areas.
 *   FILTER & CONFIGURE — what is counted (slice, measure, bands). A raised control panel.
 *   VIEW & INTERPRET   — how to read it. A browser-style tab strip whose active tab opens straight into the page below it.
 */
import type { useTheme } from '../../theme'
import { NavIcon } from './NavIcon'

type T = ReturnType<typeof useTheme>

export interface ViewTab<K extends string> { id: K; label: string; icon: string }

/** The small-caps heading above each area, with a one-line hint of what the area is for. */
export function AreaHeading({ t, icon, title, hint }: { t: T; icon: string; title: string; hint: string }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, color: t.textMuted }}>
      <NavIcon id={icon} size={15} />
      <span style={{ fontSize: 12, fontWeight: 800, letterSpacing: '0.08em', textTransform: 'uppercase', color: t.text }}>{title}</span>
      <span style={{ fontSize: 12, color: t.textFaint }}>{hint}</span>
    </div>
  )
}

/** Where the filters live — a raised panel, so it reads as controls and not as content. */
export function FilterPanel({ t, children }: { t: T; children: React.ReactNode }) {
  return (
    <section aria-label="Filter and configure" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <AreaHeading t={t} icon="filters" title="Filter & configure" hint="what is counted — applies to every view below" />
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12, padding: 12, borderRadius: 10, background: t.bgCard, border: `1px solid ${t.border}` }}>{children}</div>
    </section>
  )
}

/** Where the answers are — tabs along the top, the active one joined to the page beneath it. */
export function ViewPanel<K extends string>({ t, tabs, value, onChange, children }: {
  t: T; tabs: ViewTab<K>[]; value: K; onChange: (id: K) => void; children: React.ReactNode
}) {
  return (
    <section aria-label="View and interpret" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <AreaHeading t={t} icon="demandbars" title="View & interpret" hint="choose a view — each reads the same filtered demand differently" />
      <div>
        <div role="tablist" aria-label="Analytics views" style={{ display: 'flex', alignItems: 'flex-end', gap: 3, overflowX: 'auto', padding: '0 4px', scrollbarWidth: 'thin' }}>
          {tabs.map(tab => {
            const on = tab.id === value
            return (
              <button key={tab.id} type="button" role="tab" id={`an-tab-${tab.id}`} aria-selected={on} aria-controls="an-tabpanel" onClick={() => onChange(tab.id)}
                style={{
                  display: 'inline-flex', alignItems: 'center', gap: 8, flexShrink: 0, padding: on ? '10px 18px 11px' : '8px 16px 8px', marginBottom: -1,
                  borderRadius: '10px 10px 0 0', cursor: 'pointer', fontFamily: 'inherit', fontSize: 13.5, fontWeight: on ? 800 : 600,
                  background: on ? t.bgBase : t.bgDeep, color: on ? t.blue : t.textMuted,
                  border: `1px solid ${t.border}`, borderBottomColor: on ? t.bgBase : t.border, borderTop: `2px solid ${on ? t.blue : t.border}`,
                  position: 'relative', zIndex: on ? 1 : 0,
                }}>
                <NavIcon id={tab.icon} size={18} />{tab.label}
              </button>
            )
          })}
        </div>
        <div role="tabpanel" id="an-tabpanel" aria-labelledby={`an-tab-${value}`} style={{ padding: 14, border: `1px solid ${t.border}`, borderRadius: 10, background: t.bgBase, position: 'relative' }}>
          {children}
        </div>
      </div>
    </section>
  )
}
