import React from "react"

import { seasonalThemes } from "./seasonalThemes"

/** Covers parts of a theme's pond with its link, if it has one. */
export function PondLink({ id, hidden }: { id: string; hidden?: boolean }): React.JSX.Element {
  const link = seasonalThemes.get(id)?.link
  if (!link) return <></>
  return (
    <a
      className="pond-link no-favicon"
      href={link.href}
      aria-label={link.label}
      data-theme-id={id}
      hidden={hidden}
    >
      {link.areas.map((inset) => (
        <span key={inset} style={{ inset }} />
      ))}
    </a>
  )
}
