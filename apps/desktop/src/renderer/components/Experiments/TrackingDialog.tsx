import { useQuery } from "@tanstack/react-query"
import {
  Activity,
  Bell,
  ChartScatter,
  Files,
  FlaskConical,
  Images,
  LayoutDashboard,
  ListFilter,
  MessageSquare,
  X,
} from "lucide-react"
import { type ReactNode, useLayoutEffect, useRef, useState } from "react"
import { createPortal } from "react-dom"
import { useTranslate } from "../../i18n/language"
import { useTRPC } from "../../trpc/react"
import { Advanced } from "./Advanced"
import { Alerts } from "./Alerts"
import { Curves } from "./Curves"
import { ExperimentAssistant } from "./ExperimentAssistant"
import { Fetch } from "./Fetch"
import { Media } from "./Media"
import { Overview } from "./Overview"
import { usePanelInput } from "./panelInput"
import { Reports } from "./Reports"
import { RunComparison } from "./RunComparison"
import { RunFiles } from "./RunFiles"

interface Props {
  projectId: string
  onClose: () => void
}

/** Use the wide Analysis dialog size to leave enough room for comparisons. */
function Frame({
  title,
  children,
  onClose,
}: {
  title: string
  children: ReactNode
  onClose: () => void
}) {
  const t = useTranslate()
  const ref = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const node = ref.current
    node?.showModal()
    return () => node?.close()
  }, [])
  return createPortal(
    <dialog
      ref={ref}
      aria-label={title}
      onCancel={(event) => {
        event.preventDefault()
        event.stopPropagation()
        onClose()
      }}
      className="app-no-drag m-auto h-[min(90vh,60rem)] w-[min(95vw,78rem)] overflow-hidden rounded-xl border border-border bg-background text-foreground shadow-xl backdrop:bg-background/70"
    >
      <div className="flex h-full min-w-0 flex-col text-sm">
        <header className="flex shrink-0 items-center gap-2 border-border border-b px-5 py-3">
          <FlaskConical aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          <h2 title={title} className="min-w-0 flex-1 truncate font-medium">
            {title}
          </h2>
          <button
            aria-label={t("Close")}
            type="button"
            className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
            onClick={onClose}
          >
            <X className="size-4" aria-hidden />
          </button>
        </header>
        {children}
      </div>
    </dialog>,
    document.body,
  )
}

/** Show experiments from this server without changing the active project. */
export function OverviewDialog({
  projectId,
  onOpen,
  onClose,
}: Props & { onOpen: (id: string) => void }) {
  const t = useTranslate()
  return (
    <Frame title={t("All experiments")} onClose={onClose}>
      <div className="flex min-h-0 flex-1 flex-col overflow-auto p-4">
        <Overview projectId={projectId} onOpen={onOpen} onClose={onClose} />
      </div>
    </Frame>
  )
}

const sections = [
  ["runs", "Runs", ListFilter],
  ["curves", "Curves", Activity],
  ["analysis", "Explore", ChartScatter],
  ["reports", "Reports", LayoutDashboard],
  ["assistant", "Ask AI", MessageSquare],
  ["files", "Files", Files],
  ["media", "Media and logs", Images],
  ["alerts", "Alerts", Bell],
] as const
type Section = (typeof sections)[number][0]

/** Load full curves only while this experiment is open for comparison. */
export function TrackingDialog({
  projectId,
  id,
  title,
  onClose,
}: Props & { id: string; title: string }) {
  const [active, setActive] = useState<Section>("runs")
  const t = useTranslate()
  const input = usePanelInput(projectId)
  const trpc = useTRPC()
  const query = useQuery(
    trpc.science.experiments.panel.queryOptions(
      { ...input, id, allRuns: true },
      { refetchInterval: 5000, retry: false },
    ),
  )
  const item = query.data?.experiments.find((entry) => entry.id === id)
  const props = item ? { projectId, item } : null
  return (
    <Frame title={title} onClose={onClose}>
      <nav
        aria-label={t("Experiments")}
        className="flex shrink-0 gap-1 overflow-x-auto border-border border-b px-3 pt-1"
      >
        {sections.map(([key, label, Icon]) => (
          <button
            key={key}
            type="button"
            aria-pressed={key === active}
            data-testid={`tracking-${key}`}
            onClick={() => setActive(key)}
            className="flex shrink-0 items-center gap-1.5 border-transparent border-b-2 px-2.5 py-2 font-medium text-muted-foreground text-xs hover:text-foreground aria-pressed:border-foreground aria-pressed:text-foreground"
          >
            <Icon className="size-3.5" aria-hidden />
            {t(label)}
          </button>
        ))}
      </nav>
      <div key={active} className="min-h-0 flex-1 select-text overflow-auto p-5">
        {query.error && (
          <p role="alert" className="mb-2 text-destructive text-xs">
            {query.error.message}
          </p>
        )}
        {query.data?.warnings.length ? (
          <details className="mb-2 text-muted-foreground text-xs">
            <summary>
              {t("Data warnings")} ({query.data.warnings.length})
            </summary>
            {query.data.warnings.map((w) => (
              <p key={w}>{w}</p>
            ))}
          </details>
        ) : null}
        {query.isPending && <p className="text-muted-foreground">{t("Loading…")}</p>}
        {query.isSuccess && !item && <p>{t("Experiment not found.")}</p>}
        {props && (
          <>
            {active === "runs" && <RunComparison {...props} />}
            {active === "curves" && <Curves {...props} />}
            {active === "analysis" && <Advanced {...props} />}
            {active === "reports" && <Reports {...props} />}
            {active === "assistant" && <ExperimentAssistant {...props} />}
            {active === "files" && (
              <div className="flex flex-col gap-4">
                <Fetch {...props} />
                <RunFiles {...props} onClose={onClose} />
              </div>
            )}
            {active === "media" && <Media {...props} />}
            {active === "alerts" && <Alerts {...props} />}
          </>
        )}
      </div>
    </Frame>
  )
}
