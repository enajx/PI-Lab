import { cn } from "@pi-lab/ui"
import type { ReactNode } from "react"
import { useVisualLook, type VisualLookId } from "../preferences/preferences"
import "./visualLook.css"

/** What a small marker says: work without an agent, or the state of an agent or project. */
export type MarkKind = "busy" | "working" | "waiting" | "paused" | "idle"

interface Dot {
  x: number
  y: number
  r: number
  /** Place in the animation, 0..1 of one cycle. */
  phase: number
}

const ring: Dot[] = Array.from({ length: 8 }, (_, index) => {
  const angle = (index / 8) * 2 * Math.PI
  return { x: 6 + 4.4 * Math.cos(angle), y: 6 + 4.4 * Math.sin(angle), r: 1.3, phase: index / 8 }
})

/** A 3 by 3 block that swells from the middle outward. */
const block: Dot[] = [-1, 0, 1].flatMap((row) =>
  [-1, 0, 1].map((column) => ({
    x: 6 + column * 3.9,
    y: 6 + row * 3.9,
    r: 1.7,
    phase: Math.hypot(row, column) * 0.25,
  })),
)

/** Halfdots markers in a 12 by 12 box. Each has its own shape, so color is not the only cue. */
const DOTS: Record<MarkKind, Dot[]> = {
  busy: ring,
  working: block,
  waiting: [
    { x: 6, y: 1.9, r: 1.6, phase: 0 },
    { x: 6, y: 5.6, r: 1.6, phase: 0 },
    { x: 6, y: 10.4, r: 1.3, phase: 0 },
  ],
  paused: [
    { x: 6, y: 6, r: 2, phase: 0 },
    { x: 6, y: 2, r: 1.1, phase: 0 },
    { x: 6, y: 10, r: 1.1, phase: 0 },
    { x: 2, y: 6, r: 1.1, phase: 0 },
    { x: 10, y: 6, r: 1.1, phase: 0 },
  ],
  idle: [{ x: 6, y: 6, r: 1.1, phase: 0 }],
}

/**
 * One marker of a look. Halfdots draws its dots here; `visualLook.css` draws the ASCII
 * characters and the Terminal blocks. Size and color come from `className`, as for an icon. The nearby
 * text or label carries the meaning, so the marker is hidden from screen readers.
 */
export function Mark({
  look,
  kind,
  className,
}: {
  look: Exclude<VisualLookId, "default">
  kind: MarkKind
  className: string
}) {
  return (
    <span
      aria-hidden
      data-testid="look-mark"
      data-look={look}
      data-mark={kind}
      className={cn("look-mark", className)}
    >
      {look === "halfdots" ? (
        <svg viewBox="0 0 12 12" aria-hidden="true">
          {DOTS[kind].map(({ x, y, r, phase }) => (
            <circle
              key={`${x}-${y}`}
              cx={x}
              cy={y}
              r={r}
              style={{ animationDelay: `${phase - 1}s` }}
            />
          ))}
        </svg>
      ) : null}
    </span>
  )
}

/** The usual icon (`children`) in Default, or the chosen look's marker in its place. */
export function LookMark({
  kind,
  className,
  children,
}: {
  kind: MarkKind
  className: string
  children: ReactNode
}) {
  const [look] = useVisualLook()
  return look === "default" ? children : <Mark look={look} kind={kind} className={className} />
}
