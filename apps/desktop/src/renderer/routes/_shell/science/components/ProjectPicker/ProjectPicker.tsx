import { cn } from "@pi-lab/ui"
import { Check, ChevronDown } from "lucide-react"
import { type KeyboardEvent, useEffect, useId, useRef, useState } from "react"
import { createPortal } from "react-dom"
import { usePopupDismiss } from "../../../../../components/usePopupDismiss"

/** One project the picker offers. */
export interface ProjectPickerOption {
  id: string
  name: string
}

interface ProjectPickerProps {
  /** Stable test id on the trigger button (e.g. `tasks-project-select`). */
  testId: string
  /** Accessible name of the picker and its list. */
  label: string
  /** Hover and feature-help text, or null for none. */
  help: string | null
  /** The chosen project id; "" means the "All projects" entry when `allLabel` is set. */
  value: string
  projects: ProjectPickerOption[]
  /** Label of a leading "all projects" entry with value "", or null for no such entry. */
  allLabel: string | null
  onChange: (projectId: string) => void
}

/**
 * Project picker for a science view: a
 * button showing the chosen project, a short divider and a chevron, that opens
 * a small list styled like the app's other menus (check mark on the chosen
 * entry). Keyboard: Enter, Space or ArrowDown opens; the arrows move; Enter or
 * Space picks; Escape, Tab or a click outside closes. The trigger carries
 * `value` (the chosen id) and the test id. The caller owns the value.
 */
export function ProjectPicker({
  testId,
  label,
  help,
  value,
  projects,
  allLabel,
  onChange,
}: ProjectPickerProps) {
  const [anchor, setAnchor] = useState<DOMRect | null>(null)
  const open = anchor !== null
  const [highlight, setHighlight] = useState(0)
  const rootRef = useRef<HTMLDivElement | null>(null)
  const listRef = useRef<HTMLDivElement | null>(null)
  const baseId = useId()
  usePopupDismiss(open, [rootRef, listRef], () => setAnchor(null))

  const entries: ProjectPickerOption[] =
    allLabel === null ? projects : [{ id: "", name: allLabel }, ...projects]
  const chosenIndex = entries.findIndex((entry) => entry.id === value)
  const optionId = (index: number) => `${baseId}-option-${index}`

  useEffect(() => {
    if (!open) return
    listRef.current
      ?.querySelector<HTMLElement>(`[data-index="${highlight}"]`)
      ?.scrollIntoView?.({ block: "nearest" })
  }, [open, highlight])

  const openList = () => {
    setHighlight(Math.max(chosenIndex, 0))
    setAnchor(rootRef.current?.getBoundingClientRect() ?? null)
  }

  const pick = (index: number) => {
    const entry = entries[index]
    setAnchor(null)
    if (entry && entry.id !== value) onChange(entry.id)
  }

  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (!open) {
      if (event.key === "Enter" || event.key === " " || event.key === "ArrowDown") {
        event.preventDefault()
        openList()
      }
      return
    }
    if (event.key === "ArrowDown") {
      event.preventDefault()
      setHighlight((current) => Math.min(current + 1, entries.length - 1))
    } else if (event.key === "ArrowUp") {
      event.preventDefault()
      setHighlight((current) => Math.max(current - 1, 0))
    } else if (event.key === "Enter" || event.key === " ") {
      event.preventDefault()
      pick(highlight)
    } else if (event.key === "Tab") {
      setAnchor(null)
    }
  }

  return (
    <div ref={rootRef} className="min-w-0">
      <button
        type="button"
        data-testid={testId}
        value={value}
        role="combobox"
        aria-label={label}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? `${baseId}-list` : undefined}
        aria-activedescendant={open ? optionId(highlight) : undefined}
        title={help ?? undefined}
        data-feature-label={label}
        data-feature-help={help ?? undefined}
        onClick={() => (open ? setAnchor(null) : openList())}
        onKeyDown={onKeyDown}
        className="flex h-[min(1.75rem,calc(var(--ux-bar,32px)-2px))] w-full items-center gap-1.5 rounded-md border border-border bg-background px-2 text-foreground text-xs outline-none transition-colors hover:bg-muted/50 focus-visible:ring-1 focus-visible:ring-ring @max-[400px]/tasks:gap-0 @max-[400px]/tasks:px-1"
      >
        <span className="min-w-0 flex-1 truncate text-start">
          {entries[chosenIndex]?.name ?? ""}
        </span>
        <span aria-hidden className="h-3/5 w-px shrink-0 bg-border @max-[400px]/tasks:hidden" />
        <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
      </button>
      {open
        ? createPortal(
            <div
              ref={listRef}
              id={`${baseId}-list`}
              role="listbox"
              aria-label={label}
              style={{
                top: anchor.bottom + 4,
                ...(anchor.left + 288 > window.innerWidth - 8
                  ? { right: window.innerWidth - anchor.right }
                  : { left: anchor.left }),
                minWidth: anchor.width,
                maxHeight: Math.min(320, window.innerHeight - anchor.bottom - 12),
              }}
              className="fixed z-[60] flex w-max max-w-72 flex-col overflow-y-auto rounded-md border border-border bg-popover p-1 text-popover-foreground text-xs shadow-lg"
            >
              {entries.map((entry, index) => (
                // biome-ignore lint/a11y/useKeyWithClickEvents: the trigger handles the keyboard through aria-activedescendant.
                <div
                  key={entry.id}
                  id={optionId(index)}
                  data-index={index}
                  role="option"
                  tabIndex={-1}
                  aria-selected={index === chosenIndex}
                  onMouseEnter={() => setHighlight(index)}
                  onClick={() => pick(index)}
                  className={cn(
                    "flex h-6 w-full shrink-0 cursor-default items-center gap-1.5 rounded px-1.5 text-start text-foreground text-xs",
                    index === highlight ? "bg-accent" : "",
                  )}
                >
                  <Check
                    className={cn("size-3 shrink-0", index === chosenIndex ? "" : "invisible")}
                    aria-hidden
                  />
                  <span className="min-w-0 flex-1 truncate text-start">{entry.name}</span>
                </div>
              ))}
            </div>,
            document.body,
          )
        : null}
    </div>
  )
}
