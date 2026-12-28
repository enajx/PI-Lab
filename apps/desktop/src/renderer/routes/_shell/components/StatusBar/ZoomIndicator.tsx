import { useEffect, useState } from "react"

/** Zoom changes resize the viewport. Ignore ordinary window resizes. */
export function ZoomIndicator() {
  const [percent, setPercent] = useState<number | null>(null)
  useEffect(() => {
    const getZoom = window.piLab?.getZoomFactor
    if (!getZoom) return
    let previous = getZoom()
    let timeout: number | undefined
    const onResize = (): void => {
      const current = getZoom()
      if (current === previous) return
      previous = current
      setPercent(Math.round(current * 100))
      window.clearTimeout(timeout)
      timeout = window.setTimeout(() => setPercent(null), 5000)
    }
    window.addEventListener("resize", onResize)
    return () => {
      window.removeEventListener("resize", onResize)
      window.clearTimeout(timeout)
    }
  }, [])
  return percent === null ? null : (
    <output data-testid="app-zoom" className="shrink-0 px-1 tabular-nums text-foreground">
      {percent}%
    </output>
  )
}
