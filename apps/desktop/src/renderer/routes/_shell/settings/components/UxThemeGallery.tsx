import { cn } from "@pi-lab/ui"
import { Check } from "lucide-react"
import { useTranslate } from "../../../../i18n/language"
import { type UxThemeId, useUxTheme } from "../../../../preferences/preferences"

export const UX_THEMES = [
  { id: "default", label: "Default", description: "Standard top tabs" },
  { id: "spruce", label: "Spruce", description: "Compact, joined tabs" },
  { id: "aspen", label: "Aspen", description: "Spaced, rounded tabs" },
  { id: "cypress", label: "Cypress", description: "Vertical side tabs" },
  { id: "birch", label: "Birch", description: "Raised tabs joined to the page" },
] as const satisfies readonly { id: UxThemeId; label: string; description: string }[]

/** Cards of one fixed width that wrap, the same in the UX theme and Visual look galleries. */
export const GALLERY_GRID = "grid grid-cols-[repeat(auto-fill,min(9.5rem,100%))] gap-2"

/** The preview is an app window of 160 by 100. */
const SIDEBAR = 30
const EDITOR_END = 106
/** Panel gap, corner radius, height of the tab row, and the tabs' distance to its edges. */
const LAYOUTS: Record<UxThemeId, { gap: number; radius: number; bar: number; inset: number }> = {
  default: { gap: 3, radius: 2, bar: 13, inset: 3 },
  spruce: { gap: 1, radius: 0, bar: 11, inset: 2 },
  aspen: { gap: 6, radius: 5, bar: 15, inset: 4 },
  cypress: { gap: 3, radius: 2, bar: 13, inset: 3 },
  birch: { gap: 3, radius: 2, bar: 13, inset: 3 },
}

/** Show the sidebar, editor and panel tabs in the user's current palette. */
function LayoutPreview({ id }: { id: UxThemeId }) {
  const compact = id === "spruce"
  const rounded = id === "aspen"
  const vertical = id === "cypress"
  const raised = id === "birch"
  const { gap, radius, bar, inset } = LAYOUTS[id]
  const editor = { x: SIDEBAR + gap, width: EDITOR_END - SIDEBAR - gap * 2 }
  const panel = { x: EDITOR_END, width: 160 - EDITOR_END - gap }
  const line = gap + bar
  const between = compact ? 0.5 : 2
  const tab = {
    width: vertical ? 11 : (panel.width - inset * 2 - between * 2) / 3,
    height: vertical ? 15 : bar - inset * 2 + 1,
  }
  const strip = panel.x + panel.width - tab.width - inset * 2
  /** The line under a raised tab: along the row, up around the tab, and on to the far edge. */
  const outline = (start: number, end: number, width: number) =>
    `M${start} ${line}H${start + inset}V${gap + 5}q0-2 2-2h${width - 4}q2 0 2 2V${line}H${end}`
  return (
    <svg
      viewBox="0 0 160 100"
      aria-hidden="true"
      role="presentation"
      data-testid="ux-theme-preview"
      className="block w-full rounded border border-border bg-muted/40 text-muted-foreground rtl:-scale-x-100"
    >
      <rect width={SIDEBAR} height="100" fill="currentColor" opacity=".09" />
      <g fill="currentColor" opacity=".6">
        <rect x="5" y="6" width="13" height="3" rx="1" />
        {Array.from({ length: compact ? 11 : rounded ? 6 : 8 }, (_, index) => {
          const y = 17 + index * (compact ? 7 : rounded ? 13 : 9.5)
          return <rect key={y} x="5" y={y} width={index % 2 ? 15 : 20} height="2.5" rx="1" />
        })}
      </g>
      <g fill="var(--background)" stroke="var(--border)">
        {[editor, panel].map(({ x, width }) => (
          <rect key={x} x={x} y={gap} width={width} height={100 - gap * 2} rx={radius} />
        ))}
      </g>
      {raised ? (
        <path
          d={`${outline(editor.x, editor.x + editor.width, 22)}${outline(panel.x, panel.x + panel.width, tab.width)}`}
          stroke="currentColor"
          fill="none"
        />
      ) : (
        <path
          d={`M${editor.x} ${line}h${editor.width}${vertical ? `M${strip} ${gap}V${100 - gap}` : `M${panel.x} ${line}h${panel.width}`}`}
          stroke="var(--border)"
        />
      )}
      <path
        d={`M${editor.x + inset + 4} ${gap + bar / 2 + 1}h14m8 0h14`}
        stroke="currentColor"
        strokeWidth="3"
        opacity=".55"
      />
      <g stroke="currentColor" strokeWidth="2.5" opacity=".28">
        <path d="M44 32h28m-28 8h44m-44 8h36m-36 8h22m-22 14h40m-40 8h30" />
        <path
          d={`M${panel.x + 6} 32h${vertical ? 18 : 28}m${vertical ? -18 : -28} 8h16m-16 8h22`}
        />
      </g>
      {Array.from({ length: 3 }, (_, index) => {
        const x = vertical ? strip + inset : panel.x + inset + index * (tab.width + between)
        const y = gap + inset + (vertical ? index * (tab.height + 3) : 0)
        return (
          <rect
            key={`${x}-${y}`}
            x={x}
            y={y}
            width={tab.width}
            height={tab.height}
            rx={rounded ? tab.height / 2 : radius}
            fill="currentColor"
            className={index === 0 ? (raised ? "opacity-0" : "text-primary") : "opacity-30"}
          />
        )
      })}
    </svg>
  )
}

/** Choose a saved layout independently of the app theme and accent. */
export function UxThemeGallery() {
  const t = useTranslate()
  const [selected, setSelected] = useUxTheme()
  return (
    <fieldset className="min-w-0 px-4 py-4" aria-labelledby="ux-theme-label">
      <div id="ux-theme-label" className="text-foreground text-sm">
        {t("UX theme")}
      </div>
      <p className="mb-3 text-muted-foreground text-xs">
        {t("Change spacing and panel tabs while keeping your colors.")}
      </p>
      <div className={GALLERY_GRID}>
        {UX_THEMES.map(({ id, label, description }) => (
          <button
            type="button"
            key={id}
            aria-label={t(label)}
            aria-pressed={selected === id}
            aria-describedby={`ux-theme-description-${id}`}
            data-testid={`settings-ux-theme-${id}`}
            onClick={() => setSelected(id)}
            className={cn(
              "flex min-w-0 flex-col rounded-md border bg-background p-2 text-start text-xs outline-none transition",
              "hover:border-foreground/40 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2",
              selected === id ? "border-primary ring-1 ring-primary" : "border-border",
            )}
          >
            <LayoutPreview id={id} />
            <span className="mt-2 flex w-full items-center justify-between font-medium text-foreground">
              {t(label)}
              {selected === id ? <Check aria-hidden className="size-3.5 text-primary" /> : null}
            </span>
            <span id={`ux-theme-description-${id}`} className="text-muted-foreground">
              {t(description)}
            </span>
          </button>
        ))}
      </div>
    </fieldset>
  )
}
