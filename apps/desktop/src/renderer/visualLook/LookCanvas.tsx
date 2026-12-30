import { useEffect, useRef } from "react"
import { type DrawnLook, drawCells } from "./lookPatterns"

const FRAMES_PER_SECOND = 12

/** Density and color of a drawing at one point and time. */
export type LookDrawing = (u: number, v: number, time: number) => { density: number; color: string }

/**
 * A drawing in the characters, dots or blocks of a look. Like the Digital Rain cover, it paints
 * once and keeps no timer unless it is animated. It also stops while the window is hidden
 * or not in use, the drawing is scrolled out of view, or the system asks for reduced motion.
 */
export function LookCanvas({
  look,
  createDrawing,
  animate,
  testId,
  className,
}: {
  look: DrawnLook
  /** Read the colors for the current theme. Called again when the theme changes. */
  createDrawing: (canvas: HTMLCanvasElement) => LookDrawing
  animate: boolean
  testId: string
  className: string
}) {
  const ref = useRef<HTMLCanvasElement | null>(null)
  // Kept while a card goes idle, so its picture stops where it is and does not jump.
  const time = useRef(0)

  useEffect(() => {
    const canvas = ref.current
    const context = canvas?.getContext("2d")
    if (!canvas || !context) return
    const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)")
    let drawing = createDrawing(canvas)
    let onScreen = true
    let focused = document.hasFocus()
    let timer: number | null = null
    let last = 0
    /** Exact size on the screen. A rounded CSS size would be stretched and blur the marks. */
    let screenSize: ResizeObserverSize | undefined

    const draw = (): void => {
      const screenRatio = window.devicePixelRatio || 1
      const ratio = Math.min(screenRatio, 2)
      const pixelWidth = Math.round(
        (screenSize ? screenSize.inlineSize / screenRatio : canvas.clientWidth) * ratio,
      )
      const pixelHeight = Math.round(
        (screenSize ? screenSize.blockSize / screenRatio : canvas.clientHeight) * ratio,
      )
      if (pixelWidth === 0 || pixelHeight === 0) return
      const width = pixelWidth / ratio
      const height = pixelHeight / ratio
      if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
        canvas.width = pixelWidth
        canvas.height = pixelHeight
      }
      context.setTransform(ratio, 0, 0, ratio, 0, 0)
      context.clearRect(0, 0, width, height)
      drawCells(context, look, width, height, (u, v) => drawing(u, v, time.current))
    }
    const step = (): void => {
      const now = performance.now()
      time.current += Math.min(0.2, (now - last) / 1000)
      last = now
      draw()
    }
    const update = (): void => {
      const run =
        animate &&
        onScreen &&
        focused &&
        document.visibilityState === "visible" &&
        !reducedMotion?.matches
      canvas.dataset.animating = String(run)
      if (run && timer === null) {
        last = performance.now()
        timer = window.setInterval(step, 1000 / FRAMES_PER_SECOND)
      } else if (!run && timer !== null) {
        window.clearInterval(timer)
        timer = null
      }
    }

    const onFocus = (): void => {
      focused = true
      update()
    }
    const onBlur = (): void => {
      focused = false
      update()
    }

    draw()
    update()
    const resize = new ResizeObserver((entries) => {
      screenSize = entries.at(-1)?.devicePixelContentBoxSize[0]
      draw()
    })
    resize.observe(canvas, { box: "device-pixel-content-box" })
    // A theme or accent change sets the root's class or style.
    const theme = new MutationObserver(() => {
      drawing = createDrawing(canvas)
      draw()
    })
    theme.observe(document.documentElement, { attributeFilter: ["class", "style"] })
    const view =
      typeof IntersectionObserver === "undefined"
        ? null
        : new IntersectionObserver((entries) => {
            onScreen = entries.at(-1)?.isIntersecting ?? true
            update()
          })
    view?.observe(canvas)
    window.addEventListener("focus", onFocus)
    window.addEventListener("blur", onBlur)
    document.addEventListener("visibilitychange", update)
    reducedMotion?.addEventListener("change", update)
    return () => {
      if (timer !== null) window.clearInterval(timer)
      resize.disconnect()
      theme.disconnect()
      view?.disconnect()
      window.removeEventListener("focus", onFocus)
      window.removeEventListener("blur", onBlur)
      document.removeEventListener("visibilitychange", update)
      reducedMotion?.removeEventListener("change", update)
    }
  }, [animate, createDrawing, look])

  return (
    <canvas ref={ref} aria-hidden data-testid={testId} data-look={look} className={className} />
  )
}
