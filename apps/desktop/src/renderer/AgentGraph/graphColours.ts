import type { AgentState, ColourBy } from "./graphModel"

/** The app theme tokens the graph draws with. */
export type GraphToken =
  | "background"
  | "foreground"
  | "muted-foreground"
  | "accent-brand"
  | "panel-border"

export interface GraphColours {
  background: string
  ink: string
  soft: string
  line: string
  /** Working agents. */
  working: string
  idle: string
  /** Agents that wait for the user. */
  waiting: string
  /** Past sessions of the last week, the last month, and older. */
  past: readonly [string, string, string]
  area: string
  /** Projects or agent types, in a fixed order; later ones use `soft`. */
  hues: readonly string[]
}

type Rgb = readonly [number, number, number]
type Oklch = readonly [lightness: number, chroma: number, hue: number]

const linear = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
const encoded = (v: number) => (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055)

function fromHex(hex: string): Rgb {
  const n = Number.parseInt(hex.slice(1), 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}
function toHex(rgb: Rgb): string {
  const part = (v: number) =>
    Math.max(0, Math.min(255, Math.round(v)))
      .toString(16)
      .padStart(2, "0")
  return `#${part(rgb[0])}${part(rgb[1])}${part(rgb[2])}`
}

function oklch([lightness, chroma, hue]: Oklch): string {
  const a = chroma * Math.cos((hue * Math.PI) / 180)
  const b = chroma * Math.sin((hue * Math.PI) / 180)
  const l = (lightness + 0.3963377774 * a + 0.2158037573 * b) ** 3
  const m = (lightness - 0.1055613458 * a - 0.0638541728 * b) ** 3
  const s = (lightness - 0.0894841775 * a - 1.291485548 * b) ** 3
  return toHex([
    255 * encoded(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    255 * encoded(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    255 * encoded(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s),
  ])
}
function toOklch(hex: string): Oklch {
  const [red, green, blue] = fromHex(hex)
  const [r, g, b] = [linear(red / 255), linear(green / 255), linear(blue / 255)]
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
  const x = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s
  const y = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s
  const hue = ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, Math.hypot(x, y), hue]
}

/**
 * Theme tokens are `#rrggbb` or `oklch(l c h)`. The build shortens them, for
 * example to `#fff` and `oklch(18% .005 75)`. Anything else is a mistake.
 */
function parse(css: string): string {
  const value = css.trim().toLowerCase()
  if (/^#[0-9a-f]{6}$/u.test(value)) return value
  if (/^#[0-9a-f]{3}$/u.test(value)) return value.replace(/[0-9a-f]/gu, "$&$&")
  const parts = /^oklch\(\s*([\d.]+)(%?)\s+([\d.]+)\s+([\d.]+)\s*\)$/u.exec(value)
  if (parts) {
    const lightness = Number(parts[1]) / (parts[2] ? 100 : 1)
    return oklch([lightness, Number(parts[3]), Number(parts[4])])
  }
  throw new Error(`The agent graph cannot read the theme colour "${css}"`)
}

/** Mix two `#rrggbb` colours. */
export function blend(from: string, to: string, share: number): string {
  const [a, b] = [fromHex(from), fromHex(to)]
  const part = (i: 0 | 1 | 2) => a[i] + (b[i] - a[i]) * share
  return toHex([part(0), part(1), part(2)])
}

/** The same colour, no stronger than `chroma`. */
function calm(color: string, chroma: number): string {
  const [lightness, own, hue] = toOklch(color)
  return own <= chroma ? color : oklch([lightness, chroma, hue])
}

/** Blue, ochre, green, plum, rose and teal; neighbours differ in lightness too. */
const HUES = [245, 88, 145, 325, 15, 195]
const HUE_LIGHTNESS = [0, 0.08, 0.04, -0.06, 0.1, -0.1]

/**
 * Every colour comes from the selected app theme and accent. Agents that wait for
 * the user are always warm. A theme whose accent is already warm uses it for them,
 * and its working agents take the neutral text colour instead.
 */
export function graphColours(token: (name: GraphToken) => string): GraphColours {
  const background = parse(token("background"))
  const ink = parse(token("foreground"))
  const soft = parse(token("muted-foreground"))
  const dark = toOklch(background)[0] < 0.6
  // `panel-border` is set only when the user picked an accent.
  const accent = parse(token("panel-border") || token("accent-brand"))
  const [, chroma, hue] = toOklch(accent)
  const warm = chroma > 0.07 && (hue < 95 || hue > 330)
  const working = warm ? blend(background, ink, dark ? 0.88 : 0.7) : calm(accent, 0.1)
  const clay = oklch(dark ? [0.74, 0.1, 48] : [0.66, 0.105, 45])
  return {
    background,
    ink,
    soft,
    line: blend(background, soft, 0.42),
    working,
    idle: blend(background, working, dark ? 0.3 : 0.32),
    waiting: warm ? calm(accent, 0.13) : clay,
    past: [
      blend(background, soft, 0.34),
      blend(background, soft, 0.26),
      blend(background, soft, 0.19),
    ],
    area: blend(background, working, dark ? 0.055 : 0.065),
    hues: HUES.map((degrees, i) =>
      oklch([(dark ? 0.72 : 0.6) + (HUE_LIGHTNESS[i] ?? 0), 0.07, degrees]),
    ),
  }
}

/** The colours of the theme that is shown now, from the root element. */
export function readGraphColours(): GraphColours {
  const style = getComputedStyle(document.documentElement)
  return graphColours((name) => style.getPropertyValue(`--${name}`))
}

/** Call back when the theme provider writes another theme or accent on the root element. */
export function watchTheme(onChange: () => void): () => void {
  const theme = new MutationObserver(onChange)
  theme.observe(document.documentElement, { attributeFilter: ["class", "style"] })
  return () => theme.disconnect()
}

/** An agent's fill. `hue` is the colour of its project or agent type, or the working colour. */
export function agentColour(
  colours: GraphColours,
  by: ColourBy,
  hue: string,
  state: AgentState,
): string {
  const byState = by === "state"
  if (state === "idle") return byState ? colours.idle : blend(colours.background, hue, 0.38)
  return state === "waiting" && byState ? colours.waiting : hue
}

/** A project's area takes a little of its colour when projects are coloured. */
export function areaColour(colours: GraphColours, by: ColourBy, hue: string | undefined): string {
  return by === "project" && hue ? blend(colours.background, hue, 0.09) : colours.area
}
