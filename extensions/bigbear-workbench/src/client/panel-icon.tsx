/**
 * Decorative occupant for the workbench `sidebar.panellist` entry: a gauge
 * glyph echoing the panel's pipeline-and-meters content. The sidebar owns the
 * row's accessible label, so the glyph is aria-hidden.
 */
import type { JSX } from 'react'

export function WorkbenchPanelIcon({ size }: { size: number; active?: boolean }): JSX.Element {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M4.5 13.5a7.5 7.5 0 1 1 15 0" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
      <path d="M12 13.5 15.5 9" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
      <circle cx="12" cy="13.5" r="1.4" fill="currentColor" />
      <path d="M5 18h14" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  )
}
