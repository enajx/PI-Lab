import { cn } from "@pi-lab/ui"
import { Check } from "lucide-react"
import { useTranslate } from "../../../../i18n/language"
import { type UxThemeId, useUxTheme } from "../../../../preferences/preferences"

export const UX_THEMES = [
  { id: "default", label: "Default", description: "Standard top tabs" },
  { id: "spruce", label: "Spruce", description: "Compact, joined tabs" },
  { id: "aspen", label: "Aspen", description: "Spaced, rounded tabs" },
  { id: "cypress", label: "Cypress", description: "Vertical side tabs" },
  { id: "willow", label: "Willow", description: "Tabs at the bottom" },
  { id: "oak", label: "Oak", description: "Wide tabs in rows" },
  { id: "cedar", label: "Cedar", description: "Editor tabs at the window edge" },
  { id: "birch", label: "Birch", description: "Raised tabs joined to the page" },
] as const satisfies readonly { id: UxThemeId; label: string; description: string }[]

/** Show the sidebar, editor and panel tabs in the user's current palette. */
function LayoutPreview({ id }: { id: UxThemeId }) {
  const compact = id === "spruce"
  const rounded = id === "aspen"
  const wrapped = id === "oak"
  const gap = id === "cedar" ? 0 : compact ? 1 : rounded ? 6 : 3
  const radius = compact ? 0 : rounded ? 5 : 2
  const vertical = id === "cypress"
  const columns = vertical ? 1 : wrapped ? 2 : 3
  const originX = vertical ? 154 : wrapped ? 116 : 114
  const originY = id === "willow" ? 43 : gap + 2
  return (
    <svg
      viewBox="0 0 180 56"
      aria-hidden="true"
      role="presentation"
      className="w-full rounded border border-border bg-muted/40 text-muted-foreground rtl:-scale-x-100"
    >
      <rect width="33" height="56" fill="currentColor" opacity=".09" />
      <g fill="currentColor" opacity=".6">
        <rect x="5" y="5" width="14" height="3" rx="1" />
        {Array.from({ length: compact ? 7 : rounded ? 4 : 5 }, (_, index) => {
          const y = 14 + index * (compact ? 5.5 : rounded ? 10 : 8)
          return <rect key={y} x="5" y={y} width={index % 2 ? 17 : 22} height="2.5" rx="1" />
        })}
      </g>
      <g fill="var(--background)" stroke="var(--border)">
        <rect x={33 + gap} y={gap} width={79 - gap * 2} height={56 - gap * 2} rx={radius} />
        <rect x="112" y={gap} width={68 - gap} height={56 - gap * 2} rx={radius} />
      </g>
      {id === "cedar" ? (
        <rect x="36" y="1" width="21" height="8" rx="3" fill="var(--selected)" />
      ) : null}
      {id === "birch" ? (
        <path
          d="M36 12h4V8q0-3 3-3h13q3 0 3 3v4h50M112 14h3V8q0-3 3-3h12q3 0 3 3v6h44"
          stroke="currentColor"
          fill="none"
        />
      ) : null}
      <path
        d={`M${34 + gap} ${gap + 9}H${111 - gap}`}
        stroke={id === "birch" ? "none" : "var(--border)"}
      />
      <path
        d={`M${37 + gap} ${gap + 5}h14m4 0h10`}
        stroke="currentColor"
        strokeWidth="3"
        opacity=".55"
      />
      <g stroke="currentColor" strokeWidth="2.5" opacity=".28">
        <path d="M46 23h30m-30 6h48m-48 6h40m-40 6h24" />
        <path d="M118 29h29m-29 6h19m-19 6h25" />
      </g>
      {Array.from({ length: wrapped ? 4 : 3 }, (_, index) => {
        const x = originX + (index % columns) * (wrapped ? 29 : 21)
        const y = originY + Math.floor(index / columns) * (vertical ? 13 : 10)
        return (
          <rect
            key={`${x}-${y}`}
            x={x}
            y={y}
            width={wrapped ? 25 : compact ? 20 : 17}
            height={wrapped ? 5 : 8}
            rx={rounded ? 4 : radius}
            fill="currentColor"
            className={index === 0 ? (id === "birch" ? "opacity-0" : "text-primary") : "opacity-30"}
          />
        )
      })}
      {wrapped ? <path d="M116 13h25" stroke="var(--primary)" strokeWidth="1.5" /> : null}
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
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(10rem,100%),1fr))] gap-2">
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
