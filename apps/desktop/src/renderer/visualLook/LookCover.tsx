import { useCallback } from "react"
import { LookCanvas } from "./LookCanvas"
import { coverField, type DrawnLook } from "./lookPatterns"

/** `#rrggbb` as numbers, darker on a light page so the thin marks stay readable. */
function channels(hex: string, dark: boolean): number[] {
  return [1, 3, 5].map((start) => {
    const value = Number.parseInt(hex.slice(start, start + 2), 16)
    return dark ? value : value * 0.72
  })
}

/** A project's cover in a look: its own gradient colors, moving only while an agent works. */
export function LookCover({
  look,
  seed,
  palette,
  animate,
  testId,
}: {
  look: DrawnLook
  seed: number
  palette: readonly string[]
  animate: boolean
  testId: string
}) {
  // The palette is a new array on every project refresh; its text is not.
  const colors = palette.join()
  const createDrawing = useCallback(() => {
    const dark = document.documentElement.classList.contains("dark")
    const inks = colors.split(",").map((color) => channels(color, dark))
    return (u: number, v: number, time: number) => {
      const { density, shares } = coverField(seed, inks.length, u, v, time)
      const [red, green, blue] = [0, 1, 2].map((channel) =>
        Math.round(
          inks.reduce((sum, ink, index) => sum + (ink[channel] ?? 0) * (shares[index] ?? 0), 0),
        ),
      )
      return { density, color: `rgb(${red} ${green} ${blue})` }
    }
  }, [colors, seed])
  return (
    <LookCanvas
      look={look}
      createDrawing={createDrawing}
      animate={animate}
      testId={testId}
      className="size-full bg-background"
    />
  )
}
