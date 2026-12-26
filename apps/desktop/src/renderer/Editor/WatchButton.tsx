import { Radio } from "lucide-react"
import { type RefObject, useEffect, useRef } from "react"
import { useTranslate } from "../i18n/language"

export const WATCH_INTERVAL_MS = 450

export interface WatchPosition {
  relPath: string
  top: number
  left: number
  sourceLocation?: { line: number; column: number } | null
  follow: boolean
  focused: boolean
  anchor: number
  head: number
}

/** Pass the reader's position between CodeMirror instances on a watched reload. */
export function useWatchScroll(watching: boolean): RefObject<WatchPosition | null> | undefined {
  const position = useRef<WatchPosition | null>(null)
  useEffect(() => {
    if (!watching) position.current = null
  }, [watching])
  return watching ? position : undefined
}

/** Follow disk edits for just this file. */
export function WatchButton({
  active,
  onChange,
  testId,
}: {
  active: boolean
  onChange: (next: boolean) => void
  testId: string
}) {
  const t = useTranslate()
  return (
    <button
      type="button"
      data-testid={testId}
      aria-pressed={active}
      className="app-no-drag flex h-6 shrink-0 items-center gap-1 rounded px-1.5 text-xs hover:bg-accent/60 aria-pressed:bg-accent aria-pressed:text-foreground"
      onClick={() => onChange(!active)}
      data-feature-help={t(
        "Follow file changes and stay at the bottom for new lines. Unsaved edits pause reloading.",
      )}
    >
      <Radio className="size-3.5" aria-hidden />
      {t("Watch")}
    </button>
  )
}
