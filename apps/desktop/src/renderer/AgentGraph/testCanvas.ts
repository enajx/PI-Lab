import { vi } from "vitest"

/** jsdom has no canvas. Count what is drawn on each one instead. */
export function stubCanvas() {
  const counts = new Map<
    HTMLCanvasElement,
    { frames: number; names: string[]; colours: Set<unknown> }
  >()
  const of = (canvas: HTMLCanvasElement) => {
    const row = counts.get(canvas) ?? { frames: 0, names: [], colours: new Set() }
    counts.set(canvas, row)
    return row
  }
  vi.stubGlobal(
    "Path2D",
    class {
      moveTo() {}
      quadraticCurveTo() {}
      closePath() {}
    },
  )
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (
    this: HTMLCanvasElement,
  ) {
    return new Proxy({} as Record<string, unknown>, {
      get: (target, name: string) => {
        if (name in target) return target[name]
        if (name === "measureText") return (text: string) => ({ width: text.length * 6 })
        return (...args: unknown[]) => {
          // Every full redraw starts with the transform for the screen density.
          if (name === "setTransform") {
            of(this).frames += 1
            of(this).names = []
            of(this).colours = new Set()
          }
          if (name === "fillText") of(this).names.push(String(args[0]))
        }
      },
      set: (target, name: string, value) => {
        if (name === "fillStyle") of(this).colours.add(value)
        target[name] = value
        return true
      },
    }) as never
  })
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, 1000, 700),
  )
  const theme = document.createElement("style")
  theme.textContent =
    ":root { --background: #ffffff; --foreground: #222222; --muted-foreground: #777777; --accent-brand: #0d9488 }"
  document.head.replaceChildren(theme)
  return { of }
}
