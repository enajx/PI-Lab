import { Button, cn } from "@pi-lab/ui"
import { ChevronDown } from "lucide-react"
import { type ReactNode, useRef, useState } from "react"
import { createPortal } from "react-dom"
import { usePopupDismiss } from "../../../../../components/usePopupDismiss"
import { useTranslate } from "../../../../../i18n/language"
import type { AgentChoice } from "./TasksWorkspace"

/** Where a task's agent works: the main checkout or a new git worktree. */
export type BuildPlace = "main" | "worktree"

const SELECT = "h-8 w-full rounded-md border border-border bg-background px-2 text-sm"

/** Width of the menu in px (w-72). */
const MENU_WIDTH = 288

interface AgentMenuProps {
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
  onStart: (agentId: string, place: BuildPlace) => Promise<void>
  /** Shows a failed start's message. */
  onError: (cause: unknown) => void
}

/**
 * A button that opens a small menu: choose an agent and where it works (the
 * main checkout or a new git worktree), then Start. Used by Build and Agent in
 * the TODO view and by the Agent button on a card. The menu is drawn over
 * everything at the button's place (a narrow panel would cut it off),
 * right-aligned to the button and kept inside the window.
 */
export function AgentMenu({
  label,
  selectLabel,
  icon,
  help,
  trigger,
  agents,
  defaultAgentId,
  busy,
  onStart,
  onError,
}: AgentMenuProps) {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const [chosenAgentId, setAgentId] = useState<string | null>(null)
  const [place, setPlace] = useState<BuildPlace>("main")
  const rootRef = useRef<HTMLDivElement | null>(null)
  const menuRef = useRef<HTMLDivElement | null>(null)
  usePopupDismiss(open, [rootRef, menuRef], () => setOpen(false))
  const [menuPlace, setMenuPlace] = useState<{ top: number; left: number } | null>(null)
  const toggle = () => {
    const rect = rootRef.current?.getBoundingClientRect()
    if (!open && rect) {
      setMenuPlace({ top: rect.bottom + 4, left: Math.max(8, rect.right - MENU_WIDTH) })
    }
    setOpen((current) => !current)
  }
  const agentId =
    chosenAgentId ??
    (agents.some((agent) => agent.id === defaultAgentId) ? defaultAgentId : (agents[0]?.id ?? ""))
  const places: Array<{ value: BuildPlace; label: string }> = [
    { value: "main", label: t("Main checkout") },
    { value: "worktree", label: t("New git worktree") },
  ]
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
              className="fixed z-[60] flex flex-col gap-3 rounded-md border border-border bg-popover p-3 shadow-lg"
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
              <fieldset className="flex flex-col gap-1.5 text-xs">
                <legend className="mb-1.5 font-medium">{t("Where the agent works")}</legend>
                {places.map((choice) => (
                  <label key={choice.value} className="flex items-center gap-2">
                    <input
                      type="radio"
                      name={`todo-${label}-place`}
                      aria-label={choice.label}
                      checked={place === choice.value}
                      onChange={() => setPlace(choice.value)}
                    />
                    {choice.label}
                  </label>
                ))}
              </fieldset>
              <Button
                size="sm"
                disabled={busy || !agentId}
                onClick={() =>
                  void onStart(agentId, place)
                    .then(() => setOpen(false))
                    .catch(onError)
                }
              >
                {t("Start")}
              </Button>
            </div>,
            document.body,
          )
        : null}
    </div>
  )
}
