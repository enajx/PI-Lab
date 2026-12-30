import { expect, test } from "vitest"
import { asciiCharacter, coverField, SCENES, sceneField, shadeLevel } from "./lookPatterns"

const GRID = Array.from({ length: 21 }, (_, index) => index / 20)

test("every cover has light and dark areas, moves with time and repeats for the same seed", () => {
  for (const seed of [1, 7, 42, 90210, 4294967295]) {
    const sample = (time: number) =>
      GRID.flatMap((u) => GRID.map((v) => coverField(seed, 3, u, v, time).density))
    const first = sample(0)
    expect(Math.min(...first)).toBeGreaterThanOrEqual(0)
    expect(Math.max(...first)).toBeLessThanOrEqual(1)
    expect(Math.max(...first) - Math.min(...first)).toBeGreaterThan(0.4)
    expect(sample(0)).toEqual(first)
    expect(sample(2)).not.toEqual(first)
  }
})

test("a cover's color shares add up to one for any palette size", () => {
  for (const colors of [1, 2, 3, 5]) {
    const { shares } = coverField(12, colors, 0.3, 0.6, 1)
    expect(shares).toHaveLength(colors)
    expect(shares.reduce((sum, share) => sum + share, 0)).toBeCloseTo(1)
  }
})

test("each empty-screen scene draws something and stays in range", () => {
  for (const scene of SCENES) {
    const values = GRID.flatMap((u) => GRID.map((v) => sceneField(scene, u, v, 1)))
    expect(Math.min(...values)).toBeGreaterThanOrEqual(0)
    expect(Math.max(...values)).toBeLessThanOrEqual(1)
    expect(Math.max(...values)).toBeGreaterThan(0.4)
  }
})

test("ASCII uses a blank for nothing and the heaviest character for full", () => {
  expect(asciiCharacter(0)).toBe(" ")
  expect(asciiCharacter(1)).toBe("@")
})

test("Terminal uses nothing for empty, three shades between, and a full block for full", () => {
  expect([0, 0.05, 0.25, 0.5, 0.75, 1].map(shadeLevel)).toEqual([0, 0, 1, 2, 3, 4])
})
