import { cn } from "@pi-lab/ui"
import { Cloud, Folder, GitBranch, History, type LucideIcon, Network, Palette } from "lucide-react"
import { useRef, useState } from "react"
import { usePopupDismiss } from "../components/usePopupDismiss"
import { useTranslate } from "../i18n/language"
import {
  useGraphAreas,
  useGraphColourBy,
  useGraphHistory,
  useGraphSubagents,
  useGraphWork,
} from "../preferences/preferences"
import type { ColourBy, HistoryRange } from "./graphModel"

const buttonStyle =
  "grid size-6.5 cursor-pointer place-items-center rounded-md text-muted-foreground hover:text-foreground aria-pressed:bg-accent aria-pressed:text-foreground"

function Toggle({
  label,
  help,
  icon: Icon,
  value,
  onChange,
}: {
  label: string
  help: string
  icon: LucideIcon
  value: boolean
  onChange: (next: boolean) => void
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      data-feature-label={label}
      data-feature-help={help}
      aria-pressed={value}
      className={buttonStyle}
      onClick={() => onChange(!value)}
    >
      <Icon aria-hidden className="size-3.5" />
    </button>
  )
}

/** An icon with a short list of choices. It looks pressed when the choice is not the first one. */
function Choice<Value extends string>({
  label,
  help,
  icon: Icon,
  value,
  options,
  onChange,
}: {
  label: string
  help: string
  icon: LucideIcon
  value: Value
  options: readonly (readonly [value: Value, label: string])[]
  onChange: (next: Value) => void
}) {
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  usePopupDismiss(open, [box], () => setOpen(false))
  return (
    <div ref={box} className="relative">
      <button
        ref={trigger}
        type="button"
        aria-label={label}
        title={label}
        data-feature-label={label}
        data-feature-help={help}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-pressed={value !== options[0]?.[0]}
        className={buttonStyle}
        onClick={() => setOpen(!open)}
      >
        <Icon aria-hidden className="size-3.5" />
      </button>
      {open ? (
        <div
          role="menu"
          aria-label={label}
          className="absolute top-8.5 right-0 z-10 flex max-h-72 max-w-60 flex-col overflow-y-auto rounded-lg border border-border bg-popover p-1 text-popover-foreground text-xs shadow-xl"
        >
          {options.map(([id, name]) => (
            <button
              key={id}
              type="button"
              role="menuitemradio"
              aria-checked={id === value}
              className={cn(
                "shrink-0 cursor-pointer truncate whitespace-nowrap rounded-md px-2.5 py-1 text-start text-muted-foreground hover:text-foreground",
                id === value && "bg-accent text-foreground",
              )}
              onClick={() => {
                onChange(id)
                setOpen(false)
                trigger.current?.focus()
              }}
            >
              {name}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  )
}

/** What the graph shows, as six small icons that stay pale until they are used. */
export function GraphToolbar({
  projects,
  projectId,
  onProject,
}: {
  projects: { id: string; name: string }[]
  projectId: string | null
  onProject: (id: string | null) => void
}) {
  const t = useTranslate()
  const [subagents, setSubagents] = useGraphSubagents()
  const [work, setWork] = useGraphWork()
  const [areas, setAreas] = useGraphAreas()
  const [history, setHistory] = useGraphHistory()
  const [colourBy, setColourBy] = useGraphColourBy()
  return (
    <div
      role="toolbar"
      aria-label={t("Agent graph")}
      className="absolute top-3 right-3 flex gap-px rounded-lg border border-border bg-popover p-0.5 opacity-70 transition-opacity focus-within:opacity-100 hover:opacity-100"
    >
      <Choice
        label={t("Projects")}
        help={t("Show all projects or only one.")}
        icon={Folder}
        value={projectId ?? ""}
        options={[
          ["", t("All projects")],
          ...projects.map((project) => [project.id, project.name] as const),
        ]}
        onChange={(id) => onProject(id || null)}
      />
      <Toggle
        label={t("Subagents")}
        help={t("Show the agents that your agents started.")}
        icon={Network}
        value={subagents}
        onChange={setSubagents}
      />
      <Toggle
        label={t("Tasks and branches")}
        help={t("Show the task and the Git branch of each agent.")}
        icon={GitBranch}
        value={work}
        onChange={setWork}
      />
      <Toggle
        label={t("Project areas")}
        help={t("Show a soft shape behind each project.")}
        icon={Cloud}
        value={areas}
        onChange={setAreas}
      />
      <Choice<HistoryRange>
        label={t("Past sessions")}
        help={t("Show past sessions as small grey dots.")}
        icon={History}
        value={history}
        options={[
          ["off", t("Off")],
          ["today", t("Today")],
          ["week", t("Last week")],
          ["month", t("Last month")],
          ["all", t("All")],
        ]}
        onChange={setHistory}
      />
      <Choice<ColourBy>
        label={t("Color by")}
        help={t("Color agents by state, project or agent type.")}
        icon={Palette}
        value={colourBy}
        options={[
          ["state", t("State")],
          ["project", t("Project")],
          ["agent", t("Agent type")],
        ]}
        onChange={setColourBy}
      />
    </div>
  )
}
