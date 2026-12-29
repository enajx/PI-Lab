import { PanelsTopLeft } from "lucide-react"
import { type CSSProperties, useEffect, useRef, useState } from "react"
import { usePopupDismiss } from "../../../../components/usePopupDismiss"
import { useTranslate } from "../../../../i18n/language"
import { type UxThemeId, useNumberPref, useUxTheme } from "../../../../preferences/preferences"
import { UX_THEMES, WINDOW_TABS } from "../../settings/components/UxThemeGallery"

const DEFAULTS = {
  default: { file: 26, type: 14, gap: 12, radius: 8 },
  spruce: { file: 22, type: 13, gap: 6, radius: 2 },
  aspen: { file: 32, type: 14, gap: 16, radius: 16 },
  cypress: { file: 24, type: 13, gap: 8, radius: 6 },
  willow: { file: 28, type: 14, gap: 10, radius: 10 },
  oak: { file: 30, type: 14, gap: 12, radius: 4 },
  cedar: { file: 26, type: 13, gap: 5, radius: 9 },
  birch: { file: 28, type: 14, gap: 8, radius: 7 },
  fir: { file: 22, type: 13, gap: 4, radius: 2 },
  maple: { file: 32, type: 14, gap: 10, radius: 16 },
  elm: { file: 28, type: 14, gap: 6, radius: 7 },
  alder: { file: 30, type: 14, gap: 8, radius: 4 },
} satisfies Record<UxThemeId, Record<string, number>>

/** Bound saved dimensions before applying them to the workspace. */
function useDimension(
  theme: UxThemeId,
  key: "row" | "project" | "type" | "bar" | "gap" | "radius",
  label: string,
  min: number,
  max: number,
) {
  const initial =
    key === "bar" || key === "row" ? 32 : key === "project" ? 28 : DEFAULTS[theme][key]
  const [saved, set] = useNumberPref(`pi-lab.uxTheme.${theme}.${key}`, initial)
  const value = Math.max(min, Math.min(max, Math.round(saved)))
  return { key, label, min, max, initial, value, set }
}

/** The shell and the footer share live preferences for the active layout. */
function useDimensions(theme: UxThemeId) {
  return [
    useDimension(theme, "row", "Navigation row height", 28, 44),
    useDimension(theme, "project", "Project row height", 28, 44),
    useDimension(theme, "type", "Sidebar text", 11, 17),
    useDimension(theme, "bar", "Toolbar height", 24, 48),
    useDimension(theme, "gap", "Panel spacing", 0, 24),
    useDimension(theme, "radius", "Corner radius", 0, 20),
  ]
}

/** Leave the original layout untouched until the user customizes it. */
export function useLayoutProps(theme: UxThemeId) {
  const dimensions = useDimensions(theme)
  const customized = dimensions.some(({ value, initial }) => value !== initial)
  const style = Object.fromEntries(
    dimensions.map(({ key, value }) => [`--ux-${key}`, `${value}px`]),
  ) as CSSProperties
  return {
    "data-ux-tab-style": WINDOW_TABS[theme] ?? theme,
    "data-ux-window-tabs": WINDOW_TABS[theme] ? "" : undefined,
    "data-ux-theme": theme === "default" ? undefined : theme,
    "data-ux-sized": theme !== "default" || customized ? "" : undefined,
    style:
      theme !== "default" || customized
        ? ({ ...style, "--ux-file": `${DEFAULTS[theme].file}px` } as CSSProperties)
        : undefined,
  }
}

/** Allow palette access even when the user has hidden the footer. */
export function UxThemeMenu({ hiddenTrigger }: { hiddenTrigger?: boolean }) {
  const t = useTranslate()
  const [theme, setTheme] = useUxTheme()
  const dimensions = useDimensions(theme)
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const select = useRef<HTMLSelectElement>(null)
  usePopupDismiss(open, [trigger, panel], () => setOpen(false))
  useEffect(() => {
    const show = () => setOpen(true)
    window.addEventListener("pi-lab:customize-ux-theme", show)
    return () => window.removeEventListener("pi-lab:customize-ux-theme", show)
  }, [])
  useEffect(() => {
    if (open) select.current?.focus()
  }, [open])
  const title = t("Customize UX theme")
  return (
    <>
      {!hiddenTrigger && (
        <button
          type="button"
          ref={trigger}
          data-testid="status-bar-ux-theme"
          className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded px-1 py-0.5 hover:bg-muted hover:text-foreground"
          aria-expanded={open}
          aria-haspopup="dialog"
          title={title}
          data-feature-label={title}
          data-feature-help={t("Switch layouts or adjust the sizes saved for this UX theme.")}
          onClick={() => setOpen(!open)}
        >
          <PanelsTopLeft className="size-3" aria-hidden />
          {t(UX_THEMES.find(({ id }) => id === theme)?.label ?? "Default")}
        </button>
      )}
      {open && (
        <div
          role="dialog"
          aria-label={title}
          ref={panel}
          className="fixed end-3 bottom-7 z-50 grid max-h-[calc(100vh-3rem)] w-80 max-w-[calc(100vw-1.5rem)] gap-3 overflow-auto rounded-lg border border-border bg-popover p-4 text-xs text-popover-foreground shadow-xl"
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.stopPropagation()
              setOpen(false)
              trigger.current?.focus()
            }
          }}
        >
          <label className="flex items-center justify-between gap-2 font-medium text-sm">
            {t("UX theme")}
            <select
              ref={select}
              className="rounded-md border border-border bg-background px-2 py-1"
              value={theme}
              onChange={(event) => setTheme(event.currentTarget.value as UxThemeId)}
            >
              {UX_THEMES.map(({ id, label }) => (
                <option key={id} value={id}>
                  {t(label)}
                </option>
              ))}
            </select>
          </label>
          {dimensions.map(({ key, label, value, min, max, set }) => (
            <label key={key} className="grid grid-cols-[7rem_1fr_2.25rem] items-center gap-2">
              {t(label)}
              <input
                type="range"
                aria-label={t(label)}
                className="w-full min-w-0 accent-primary"
                value={value}
                aria-valuetext={`${value} px`}
                min={min}
                max={max}
                onChange={(event) => set(event.currentTarget.valueAsNumber)}
              />
              <span aria-hidden className="text-end text-muted-foreground tabular-nums">
                {value} px
              </span>
            </label>
          ))}
          <button
            type="button"
            className="justify-self-end rounded-md border border-border px-2 py-1 hover:bg-muted disabled:opacity-50"
            disabled={dimensions.every(({ value, initial }) => value === initial)}
            onClick={() => {
              for (const dim of dimensions) dim.set(dim.initial)
            }}
          >
            {t("Reset layout")}
          </button>
        </div>
      )}
    </>
  )
}
