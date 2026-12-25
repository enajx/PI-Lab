import { useQuery } from "@tanstack/react-query"
import { type FocusEvent, type PointerEvent, useEffect, useId, useRef, useState } from "react"
import { createPortal } from "react-dom"
import { ATTENTION_REFRESH_MS } from "../Attention/useAttentionItems"
import { useInterfaceLanguage, useTranslate } from "../i18n/language"
import {
  DEFAULT_EXPERIMENT_RUNS_FILE,
  useExperimentRunsFile,
  useShowProjectHoverAttention,
  useShowProjectHoverSummary,
} from "../preferences/preferences"
import { useTRPC } from "../trpc/react"

/** Show the project summary from a pointer hover or keyboard focus. */
export function useProjectHover({
  projectId,
  projectName,
  offline,
}: {
  projectId: string
  projectName: string
  offline: boolean
}) {
  const id = useId()
  const [showSummary] = useShowProjectHoverSummary()
  const [showAttention] = useShowProjectHoverAttention()
  const [anchor, setAnchor] = useState<HTMLElement | null>(null)
  const timeout = useRef<number | undefined>(undefined)
  const enabled = showSummary || showAttention

  function close() {
    window.clearTimeout(timeout.current)
    setAnchor(null)
  }

  useEffect(() => () => window.clearTimeout(timeout.current), [])
  useEffect(() => {
    if (!anchor) return
    const dismiss = () => setAnchor(null)
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") dismiss()
    }
    window.addEventListener("keydown", onKey)
    window.addEventListener("scroll", dismiss, true)
    window.addEventListener("resize", dismiss)
    return () => {
      window.removeEventListener("keydown", onKey)
      window.removeEventListener("scroll", dismiss, true)
      window.removeEventListener("resize", dismiss)
    }
  }, [anchor])

  const open = enabled && anchor !== null
  return {
    pointer: {
      onPointerEnter(event: PointerEvent<HTMLElement>) {
        if (event.pointerType === "touch" || event.buttons > 0 || !enabled) return
        window.clearTimeout(timeout.current)
        const element = event.currentTarget
        timeout.current = window.setTimeout(() => setAnchor(element), 400)
      },
      onPointerLeave: close,
      onPointerDown: close,
      onContextMenu: close,
    },
    focus: {
      onFocus(event: FocusEvent<HTMLElement>) {
        if (enabled && event.currentTarget.matches(":focus-visible")) {
          window.clearTimeout(timeout.current)
          setAnchor(event.currentTarget)
        }
      },
      onBlur: close,
      "aria-describedby": open ? id : undefined,
    },
    tooltip: open ? (
      <ProjectHoverSummary
        id={id}
        projectId={projectId}
        projectName={projectName}
        anchor={anchor}
        showSummary={showSummary}
        showAttention={showAttention}
        offline={offline}
      />
    ) : null,
  }
}

/** Read the stored summary and waiting-agent records on the hovered project's machine. */
function ProjectHoverSummary({
  id,
  projectId,
  projectName,
  anchor,
  showSummary,
  showAttention,
  offline,
}: {
  id: string
  projectId: string
  projectName: string
  anchor: HTMLElement
  showSummary: boolean
  showAttention: boolean
  offline: boolean
}) {
  const trpc = useTRPC()
  const t = useTranslate()
  const [language] = useInterfaceLanguage()
  const [runsFile] = useExperimentRunsFile()
  const status = useQuery({
    ...trpc.workflows.status.queryOptions({ projectId }),
    enabled: showSummary && !offline,
  })
  const attention = useQuery({
    ...trpc.attention.list.queryOptions({
      experimentsRelPath: runsFile.trim() || DEFAULT_EXPERIMENT_RUNS_FILE,
    }),
    enabled: showAttention && !offline,
    refetchInterval: ATTENTION_REFRESH_MS,
  })
  const waiting = (attention.data ?? [])
    .filter(
      (item) =>
        item.projectId === projectId &&
        item.kind === "agent-waiting" &&
        item.triage === null &&
        item.detail !== "turn-complete",
    )
    .sort((a, b) => (b.since ?? 0) - (a.since ?? 0))

  const summary = status.data?.summary?.result
  const { left, top, bottom, right } = anchor.getBoundingClientRect()
  const width = Math.min(320, window.innerWidth - 16)
  const spaceBelow = window.innerHeight - bottom
  const below = spaceBelow >= 240 || spaceBelow >= top
  const beside = right + width + 16 <= window.innerWidth

  return createPortal(
    <div
      role="tooltip"
      id={id}
      data-testid="project-hover-summary"
      className="pointer-events-none fixed z-40 grid gap-2 overflow-hidden rounded-lg border border-border bg-popover p-3 text-popover-foreground text-xs shadow-lg"
      style={{
        width,
        left: beside ? right + 8 : Math.max(8, Math.min(left, window.innerWidth - width - 8)),
        ...(beside
          ? { top: Math.min(top, Math.max(8, window.innerHeight - 248)) }
          : below
            ? { top: bottom + 8, maxHeight: spaceBelow - 16 }
            : { bottom: window.innerHeight - top + 8, maxHeight: top - 16 }),
      }}
    >
      <strong className="truncate">{projectName}</strong>
      {offline ? (
        <p className="text-muted-foreground">{t("Disconnected")}</p>
      ) : (
        <>
          {showSummary && (
            <p className="line-clamp-3 whitespace-pre-line break-words text-muted-foreground">
              {status.isError
                ? t("Could not read the project summary.")
                : status.isPending
                  ? t("Loading…")
                  : summary || t("No project summary yet")}
            </p>
          )}
          {showAttention &&
            (attention.isError || attention.isPending || waiting.length === 0 ? (
              <p className="text-muted-foreground">
                {attention.isError
                  ? t("Could not read waiting agents.")
                  : attention.isPending
                    ? t("Loading…")
                    : t("No agents need input.")}
              </p>
            ) : (
              <div>
                <p className="font-medium">{t("Agents waiting for input")}</p>
                <ul className="mt-1 space-y-1">
                  {waiting.slice(0, 3).map((item) => (
                    <li
                      key={item.key}
                      className="flex flex-wrap items-baseline justify-between gap-x-2"
                    >
                      <span className="min-w-0 truncate">{item.title}</span>
                      {item.since === null ? (
                        <span className="text-muted-foreground">{t("Time unknown")}</span>
                      ) : (
                        <time
                          className="text-muted-foreground"
                          dateTime={new Date(item.since).toISOString()}
                        >
                          {new Intl.DateTimeFormat(language, {
                            dateStyle: "medium",
                            timeStyle: "short",
                          }).format(item.since)}
                        </time>
                      )}
                    </li>
                  ))}
                </ul>
                {waiting.length > 3 && (
                  <p className="mt-1 text-muted-foreground">+{waiting.length - 3}</p>
                )}
              </div>
            ))}
        </>
      )}
    </div>,
    document.body,
  )
}
