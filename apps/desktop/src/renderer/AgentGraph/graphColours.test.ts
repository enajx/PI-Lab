import { readFileSync } from "node:fs"
import { join } from "node:path"
import { expect, test } from "vitest"
import {
  APP_ACCENTS,
  APP_THEMES,
  type AppThemeToken,
  contrastRatio,
  DEFAULT_ACCENT_ID,
  type ResolvedThemeMode,
  resolveAppThemeTokens,
} from "../providers/ThemeProvider/appThemes"
import { graphColours } from "./graphColours"

const css = readFileSync(
  join(import.meta.dirname, "../../../../../packages/ui/src/styles/globals.css"),
  "utf8",
)
/** Classic sets no tokens of its own, so its colours are the ones in globals.css. */
function globals(mode: ResolvedThemeMode): Map<string, string> {
  const start = css.indexOf(mode === "dark" ? "\n.dark {" : "\n:root {")
  const block = css.slice(start, css.indexOf("\n}", start))
  return new Map(
    [...block.matchAll(/--([\w-]+):\s*([^;]+);/g)].map((m) => [m[1] ?? "", m[2] ?? ""]),
  )
}
const colours = (themeId: string, mode: ResolvedThemeMode, accentId: string) => {
  const own = resolveAppThemeTokens(themeId, mode, accentId)
  const base = globals(mode)
  return graphColours((name) => own?.[name as AppThemeToken] ?? base.get(name) ?? "")
}
/** Straight distance in RGB, enough to notice two colours that became the same. */
function distance(a: string, b: string): number {
  const part = (hex: string, i: number) => Number.parseInt(hex.slice(i, i + 2), 16)
  return Math.hypot(...[1, 3, 5].map((i) => part(a, i) - part(b, i)))
}

test("states stay visible and distinct in every theme, mode and accent", () => {
  const accents = [DEFAULT_ACCENT_ID, ...APP_ACCENTS.map((accent) => accent.id), "#ff0000"]
  let checked = 0
  for (const theme of APP_THEMES)
    for (const mode of ["light", "dark"] as const)
      for (const accent of accents) {
        const c = colours(theme.id, mode, accent)
        const where = `${theme.id} ${mode} ${accent}`
        expect(contrastRatio(c.background, c.working), where).toBeGreaterThan(2.5)
        expect(contrastRatio(c.background, c.waiting), where).toBeGreaterThan(2.5)
        expect(distance(c.working, c.waiting), where).toBeGreaterThan(40)
        expect(distance(c.working, c.idle), where).toBeGreaterThan(60)
        expect(distance(c.idle, c.background), where).toBeGreaterThan(30)
        expect(distance(c.area, c.background), where).toBeGreaterThan(4)
        checked += 1
      }
  expect(checked).toBe(APP_THEMES.length * 2 * accents.length)
})

test("reads the colours as the built app writes them", () => {
  const short = new Map([
    ["background", "#fff"],
    ["foreground", "oklch(25.5% .006 90)"],
    ["muted-foreground", " oklch(55% .004 90)"],
    ["accent-brand", "oklch(70% .16 55)"],
  ])
  expect(graphColours((name) => short.get(name) ?? "")).toEqual(
    colours("default", "light", DEFAULT_ACCENT_ID),
  )
})

test("follows the chosen accent and refuses a colour it cannot read", () => {
  const plain = colours("slate", "light", DEFAULT_ACCENT_ID)
  expect(colours("slate", "light", "ultraviolet").working).not.toBe(plain.working)
  expect(() => graphColours(() => "rebeccapurple")).toThrow(/cannot read the theme colour/)
})
