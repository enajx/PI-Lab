import type { VisualLookId } from "../preferences/preferences"

/** The looks that draw with cells: characters, dots or shaded blocks. */
export type DrawnLook = Exclude<VisualLookId, "default">

/** Characters from light to dark. */
const RAMP = " .,-~:;=!*#$@"
const CHARACTER = { width: 6.4, height: 10.5, font: 10.5 }
/** Distance between dots. Every other row is shifted by half of it. */
const DOT_PITCH = 5.6
/** A Terminal cell is half as wide as it is high, like a character. */
const BLOCK = { width: 4, height: 8 }
/**
 * The light, medium and dark shade blocks as 1px dots. Cells are a whole number of these
 * tiles, so the dots of neighbouring cells go on in one even grid.
 */
const SHADES = [
  ["#...", "..#."],
  ["#.#.", ".#.#"],
  [".###", "##.#"],
]
const TAU = Math.PI * 2

const clamp = (value: number): number => Math.max(0, Math.min(1, value))

export function asciiCharacter(density: number): string {
  return RAMP[Math.round(clamp(density) * (RAMP.length - 1))] ?? " "
}

/** 0 is empty, 1 to 3 are the light, medium and dark shades, 4 is a full block. */
export function shadeLevel(density: number): number {
  return Math.round(clamp(density) * (SHADES.length + 1))
}

/** The empty pixels of each shade, made once and used as patterns to cut the dots free. */
let shadeHoles: HTMLCanvasElement[] | null = null

function createShadeHoles(): HTMLCanvasElement[] {
  return SHADES.map((rows) => {
    const tile = document.createElement("canvas")
    tile.width = 4
    tile.height = rows.length
    const context = tile.getContext("2d")
    if (!context) throw new Error("The shade tile has no 2D context")
    rows.forEach((row, y) => {
      ;[...row].forEach((dot, x) => {
        if (dot === ".") context.fillRect(x, y, 1, 1)
      })
    })
    return tile
  })
}

/** A rectangle drawn with one shade, in CSS pixels. */
export interface ShadeCell {
  level: number
  color: string
  x: number
  y: number
  width: number
  height: number
}

/**
 * Draw shaded blocks as shapes. A font leaves gaps between its shade characters and moves
 * their dots. Edges sit on whole screen pixels, so cells join without a seam.
 */
export function drawShades(context: CanvasRenderingContext2D, cells: readonly ShadeCell[]): void {
  shadeHoles ??= createShadeHoles()
  const ratio = context.getTransform().a
  const snap = (value: number): number => Math.round(value * ratio) / ratio
  const areas = shadeHoles.map(() => new Path2D())
  for (const { level, color, x, y, width, height } of cells) {
    if (level === 0) continue
    const left = snap(x)
    const top = snap(y)
    const box = [left, top, snap(x + width) - left, snap(y + height) - top] as const
    context.fillStyle = color
    context.fillRect(...box)
    areas[level - 1]?.rect(...box)
  }
  context.imageSmoothingEnabled = false
  context.globalCompositeOperation = "destination-out"
  shadeHoles.forEach((tile, index) => {
    const pattern = context.createPattern(tile, "repeat")
    const area = areas[index]
    if (!pattern || !area) throw new Error("A shade has no pattern")
    context.fillStyle = pattern
    context.fill(area)
  })
  context.globalCompositeOperation = "source-over"
}

/**
 * A cover at one point (u and v in 0..1): how dense it is, and how much of each palette
 * color it has. Soft blobs drift slowly. The seed picks one of four textures over them, so
 * projects look different.
 */
export function coverField(
  seed: number,
  colors: number,
  u: number,
  v: number,
  time: number,
): { density: number; shares: number[] } {
  const texture = seed % 4
  const phase = (seed % 997) / 7
  const shares = new Array<number>(colors).fill(0)
  const blobs = Math.max(3, colors)
  let strongest = 0
  let sum = 0
  let weight = 0
  for (let index = 0; index < blobs; index += 1) {
    const angle = time * (0.3 + 0.06 * index) + phase + (index * TAU) / blobs
    const x = 0.5 + 0.36 * Math.cos(angle)
    const y = 0.5 + 0.34 * Math.sin(angle * 1.27 + index)
    const near = Math.exp(-((u - x) ** 2 * 7 + (v - y) ** 2 * 4.5))
    strongest = Math.max(strongest, near)
    sum += near
    // A power keeps the colors apart but still blends them where blobs meet.
    const share = near ** 2.2 + 1e-9
    shares[index % colors] = (shares[index % colors] ?? 0) + share
    weight += share
  }
  let density = strongest * 0.75 + (sum / blobs) * 0.4
  if (texture === 1) {
    density *= 0.62 + 0.45 * Math.sin(u * 13 + 1.9 * Math.sin(v * 5 + time * 0.8) - time * 1.3)
  } else if (texture === 2) {
    density *= 0.55 + 0.5 * Math.sin(Math.hypot((u - 0.5) * 1.9, v - 0.5) * 21 - time * 1.7)
  } else if (texture === 3) {
    density *= 0.6 + 0.45 * Math.sin((u + v * 0.7) * 11 + 1.4 * Math.sin(u * 7 - time * 0.5))
  }
  return { density: clamp(density), shares: shares.map((share) => share / weight) }
}

/** The pictures of the empty Action needed, Routines and Cluster screens. */
export const SCENES = ["calm", "routines", "machines"] as const
export type Scene = (typeof SCENES)[number]

/** Density of a scene at one point. A scene is drawn 2.4 times as wide as it is high. */
export function sceneField(scene: Scene, u: number, v: number, time: number): number {
  const x = (u - 0.5) * 2.4
  const y = v - 0.5
  if (scene === "calm") {
    // The sun over slow water.
    if (y < 0.12) return clamp((0.46 - Math.hypot(x, y - 0.06)) * 3.4)
    const ripple = Math.sin(y * 34 - time * 1.1 + 1.6 * Math.sin(x * 5 + time * 0.5))
    return clamp((0.3 + 0.32 * ripple) * (1.15 - Math.abs(x)))
  }
  if (scene === "routines") {
    // A dial with a hand's glow going around it.
    const radius = Math.hypot(x, y)
    const behind = (((Math.atan2(y, x) - time * 0.9) % TAU) + TAU) % TAU
    const rim = clamp(1.15 - Math.abs(radius - 0.36) * 8)
    return clamp(rim * (0.34 + 0.66 * (behind / TAU) ** 3) + clamp(1.2 - radius * 9))
  }
  // Three racks with lights that change at their own pace.
  const rack = Math.floor((x + 0.78) / 0.52)
  const across = ((((x + 0.78) % 0.52) + 0.52) % 0.52) / 0.52
  if (rack < 0 || rack > 2 || across < 0.1 || across > 0.9 || Math.abs(y) > 0.44) return 0
  const shelf = Math.floor((y + 0.44) / 0.22)
  const down = ((y + 0.44) % 0.22) / 0.22
  if (down < 0.16) return 0.3
  const light = across > 0.62 && down > 0.4 && down < 0.9
  if (!light) return 0.16
  return clamp(0.55 + 0.45 * Math.sin(time * (1.1 + rack * 0.4) + shelf * 1.9 + rack * 2.3))
}

/** Fill the canvas with a look's cells. `cell` gives the density and color at a point. */
export function drawCells(
  context: CanvasRenderingContext2D,
  look: DrawnLook,
  width: number,
  height: number,
  cell: (u: number, v: number) => { density: number; color: string },
): void {
  if (look === "ascii") {
    context.font = `${CHARACTER.font}px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace`
    context.textAlign = "center"
    context.textBaseline = "middle"
    for (let y = CHARACTER.height / 2; y < height + CHARACTER.height / 2; y += CHARACTER.height) {
      for (let x = CHARACTER.width / 2; x < width + CHARACTER.width / 2; x += CHARACTER.width) {
        const { density, color } = cell(x / width, y / height)
        const character = asciiCharacter(density)
        if (character === " ") continue
        context.globalAlpha = 0.45 + 0.55 * density
        context.fillStyle = color
        context.fillText(character, x, y)
      }
    }
    context.globalAlpha = 1
    return
  }
  if (look === "terminal") {
    const cells: ShadeCell[] = []
    for (let y = 0; y < height; y += BLOCK.height) {
      for (let x = 0; x < width; x += BLOCK.width) {
        const { density, color } = cell(
          (x + BLOCK.width / 2) / width,
          (y + BLOCK.height / 2) / height,
        )
        cells.push({ ...BLOCK, level: shadeLevel(density), color, x, y })
      }
    }
    drawShades(context, cells)
    return
  }
  const rowHeight = DOT_PITCH * 0.87
  for (let row = 0; row * rowHeight < height + DOT_PITCH; row += 1) {
    const y = row * rowHeight
    for (let x = row % 2 ? DOT_PITCH / 2 : 0; x < width + DOT_PITCH; x += DOT_PITCH) {
      const { density, color } = cell(x / width, y / height)
      if (density < 0.04) continue
      context.fillStyle = color
      context.beginPath()
      context.arc(x, y, DOT_PITCH * 0.55 * Math.sqrt(density), 0, TAU)
      context.fill()
    }
  }
}
