import {
  AgentStart,
  type BuildPlace,
  type LaunchChoice,
} from "../../../../../components/AgentStart"

export type { BuildPlace, LaunchChoice }

import { Button, cn } from "@pi-lab/ui"
import { ChevronDown } from "lucide-react"
import { type ReactNode, useRef, useState } from "react"
import { createPortal } from "react-dom"
import { usePopupDismiss } from "../../../../../components/usePopupDismiss"
import { useTranslate } from "../../../../../i18n/language"
import type { AgentChoice } from "./TasksWorkspace"

const SELECT = "h-8 w-full rounded-md border border-border bg-background px-2 text-sm"

/** Width of the menu in px (w-72). */
const MENU_WIDTH = 288

interface AgentMenuProps {
  projectId: string
  /** The button's name. */
  label: string
  /** The name of the menu's agent select. */
  selectLabel: string
  icon: ReactNode
  /** What the button does, for the feature help. */
  help: string
  /** A labelled button (TODO view) or a small icon-only button (a card). */
  trigger: "button" | "icon"
  agents: AgentChoice[]
  defaultAgentId: string
  busy: boolean
  onStart: (agentId: string, place: BuildPlace, choice: LaunchChoice) => Promise<void>
  /**
   * Start the agent autonomously (spec check first, then a new git worktree in
   * the background), offered next to Supervised; null for a menu without it.
   */
  onAutonomous: ((agentId: string, choice: LaunchChoice) => Promise<void>) | null
  /** Shows a failed start's message. */
  onError: (cause: unknown) => void
}

/** The Tasks agent picker opens above the board or task panel, within the window. */
export function AgentMenu({
  projectId,
  label,
  selectLabel,
  icon,
  help,
  trigger,
  agents,
  defaultAgentId,
  busy,
  onStart,
  onAutonomous,
  onError,
}: AgentMenuProps) {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const [chosenAgentId, setAgentId] = useState<string | null>(null)
  const [autonomous, setAutonomous] = useState(false)
  const rootRef = useRef<HTMLDivElement | null>(null)
  const menuRef = useRef<HTMLDivElement | null>(null)
  usePopupDismiss(open, [rootRef, menuRef], () => setOpen(false))
  const [menuPlace, setMenuPlace] = useState<{ top: number; left: number } | null>(null)
  const toggle = () => {
    const rect = rootRef.current?.getBoundingClientRect()
    if (!open && rect) {
      setMenuPlace({
        top: Math.max(8, Math.min(rect.bottom + 4, window.innerHeight - 560)),
        left: Math.max(8, rect.right - MENU_WIDTH),
      })
    }
    setOpen((current) => !current)
  }
  const agentId =
    chosenAgentId ??
    (agents.some((agent) => agent.id === defaultAgentId) ? defaultAgentId : (agents[0]?.id ?? ""))
  return (
    <div ref={rootRef} className="relative">
      {trigger === "button" ? (
        <Button
          size="sm"
          className="h-8 gap-1.5"
          aria-label={label}
          data-feature-help={help}
          aria-expanded={open}
          disabled={busy || agents.length === 0}
          onClick={toggle}
        >
          {icon}
          {label}
          <ChevronDown className="size-3.5" />
        </Button>
      ) : (
        <button
          type="button"
          aria-label={label}
          title={label}
          data-feature-help={help}
          aria-expanded={open}
          disabled={busy || agents.length === 0}
          onClick={toggle}
          className={cn(
            "flex size-6 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-50",
          )}
        >
          {icon}
        </button>
      )}
      {open && menuPlace
        ? createPortal(
            <div
              ref={menuRef}
              style={{ top: menuPlace.top, left: menuPlace.left, width: MENU_WIDTH }}
              className="fixed z-[60] max-h-[calc(100vh-1rem)] overflow-y-auto flex flex-col gap-3 rounded-md border border-border bg-popover p-3 shadow-lg"
            >
              <label className="flex flex-col gap-1.5 text-xs">
                <span className="font-medium">{t("Agent")}</span>
                <select
                  aria-label={selectLabel}
                  value={agentId}
                  onChange={(event) => setAgentId(event.target.value)}
                  className={SELECT}
                >
                  {agents.map((agent) => (
                    <option key={agent.id} value={agent.id}>
                      {agent.label}
                    </option>
                  ))}
                </select>
              </label>
              {onAutonomous ? (
                <fieldset className="flex flex-col gap-1.5 text-xs">
                  <legend className="mb-1.5 font-medium">{t("How the agent works")}</legend>
                  <label className="flex items-center gap-2">
                    <input
                      type="radio"
                      name={`todo-${label}-mode`}
                      aria-label={t("Supervised")}
                      checked={!autonomous}
                      onChange={() => setAutonomous(false)}
                    />
                    {t("Supervised")}
                  </label>
                  <label className="flex items-center gap-2">
                    <input
                      type="radio"
                      name={`todo-${label}-mode`}
                      aria-label={t("Autonomous")}
                      checked={autonomous}
                      onChange={() => setAutonomous(true)}
                    />
                    {t("Autonomous")}
                  </label>
                </fieldset>
              ) : null}
              {autonomous ? (
                <p className="text-muted-foreground text-xs">
                  {t(
                    "The item's spec is checked first. Then the agent works in a new git worktree in the background; you hear back through Review.",
                  )}
                </p>
              ) : null}
              <AgentStart
                key={agentId}
                projectId={projectId}
                agentId={agentId}
                autonomous={autonomous}
                dialog={false}
                gitAvailable
                onStart={async (place, choice) => {
                  const started =
                    autonomous && onAutonomous
                      ? onAutonomous(agentId, choice)
                      : onStart(agentId, place, choice)
                  void started.catch(onError)
                  await started
                  setOpen(false)
                }}
              >
                {(start, disabled) => (
                  <Button size="sm" disabled={disabled || busy || !agentId} onClick={start}>
                    {t("Start")}
                  </Button>
                )}
              </AgentStart>
            </div>,
            document.body,
          )
        : null}
    </div>
  )
}
