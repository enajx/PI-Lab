// @ts-check
/**
 * Build the README's animated Π from the "Original" variation in spinning-pi-binary.html.
 * GitHub removes scripts from READMEs, so the motion is stored in the SVG as brightness over time.
 * Run: node docs/animations/build-readme-pi.mjs
 */
import { readFileSync, writeFileSync } from "node:fs"

/** @typedef {{ bit: number, levels: number[] }} Cell */

const HERE = new URL("./", import.meta.url)
const FPS = 15
const LOOP_SECONDS = (2 * Math.PI) / 0.525 // the tilt's period, exactly two full spins
const START_SECONDS = 0.4 // a readable Π, also the still picture for reduced motion
const TOLERANCE = 0.035 // largest brightness error when dropping frames
const CELL_WIDTH = 10
const CELL_HEIGHT = 20
const INKS = { dark: "#f2f2f4", light: "#1f2328" }

const html = readFileSync(new URL("spinning-pi-binary.html", HERE), "utf8")
const code = html.split("<script>")[1].split("/* ---------- Page ---------- */")[0]
const { VARIATIONS, COLS, ROWS } = new Function(`${code}; return { VARIATIONS, COLS, ROWS }`)()
const original = VARIATIONS.find((/** @type {{ name: string }} */ v) => v.name === "Original")
if (!original) throw new Error('No "Original" variation in spinning-pi-binary.html')

/** Record the brightness of every character over one loop. The last frame equals the first. */
function record() {
  const frames = Math.round(LOOP_SECONDS * FPS)
  /** @type {Map<number, Cell>} */
  const cells = new Map()
  for (let f = 0; f <= frames; f++) {
    const time = START_SECONDS + ((f % frames) / frames) * LOOP_SECONDS
    const put = (/** @type {number} */ c, /** @type {number} */ r, /** @type {number} */ bit, /** @type {number} */ alpha) => {
      const key = r * COLS + c
      const cell = cells.get(key) ?? { bit, levels: new Array(frames + 1).fill(0) }
      cell.levels[f] = Math.min(1, alpha)
      cells.set(key, cell)
    }
    original.draw(put, null, time, original.pose)
  }
  return { cells, frames }
}

/** Frames to keep so that straight lines between them stay within TOLERANCE.
 * @param {number[]} levels @param {number} from @param {number} to @returns {number[]} */
function keep(levels, from, to) {
  let worst = 0
  let at = -1
  for (let i = from + 1; i < to; i++) {
    const line = levels[from] + ((levels[to] - levels[from]) * (i - from)) / (to - from)
    const error = Math.abs(levels[i] - line)
    if (error > worst) [worst, at] = [error, i]
  }
  return worst <= TOLERANCE ? [to] : [...keep(levels, from, at), ...keep(levels, at, to)]
}

/** Shortest text for a number between 0 and 1. @param {number} n @param {number} digits */
const short = (n, digits) => String(+n.toFixed(digits)).replace(/^0\./, ".")

const { cells, frames } = record()
const moving = []
const still = []
for (const [key, { bit, levels }] of cells) {
  const spot = `<use href="#${bit ? "i" : "o"}" x="${(key % COLS) * CELL_WIDTH}" y="${Math.floor(key / COLS) * CELL_HEIGHT}"`
  const kept = [0, ...keep(levels, 0, frames)]
  const values = kept.map((i) => short(levels[i], 2)).join(";")
  const times = kept.map((i) => short(i / frames, 4)).join(";")
  moving.push(
    `${spot} opacity="${short(levels[0], 2)}"><animate attributeName="opacity" dur="${LOOP_SECONDS.toFixed(3)}s" repeatCount="indefinite" values="${values}" keyTimes="${times}"/></use>`,
  )
  if (levels[0]) still.push(`${spot} opacity="${short(levels[0], 2)}"/>`)
}

for (const [theme, ink] of Object.entries(INKS)) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${COLS * CELL_WIDTH} ${ROWS * CELL_HEIGHT}" fill="none" stroke="${ink}" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
<title>PI lab</title>
<style>.still{display:none}@media (prefers-reduced-motion:reduce){.still{display:inline}.moving{display:none}}</style>
<defs><path id="o" d="M5 4C2.9 4 1.9 6.3 1.9 10S2.9 16 5 16 8.1 13.7 8.1 10 7.1 4 5 4ZM3.2 13 6.8 7"/><path id="i" d="M2.4 5.8 5.2 4V16M2.4 16H8"/></defs>
<g class="moving">${moving.join("")}</g>
<g class="still">${still.join("")}</g>
</svg>
`
  const name = `readme-pi-${theme}.svg`
  writeFileSync(new URL(name, HERE), svg)
  console.log(`${name}: ${cells.size} characters, ${frames} frames, ${Math.round(svg.length / 1024)} KB`)
}
