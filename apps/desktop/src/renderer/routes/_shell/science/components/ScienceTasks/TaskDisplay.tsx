import {
  isTaskBoardColumn,
  TASK_BOARD_COLUMNS,
  TASK_CARD_FIELDS,
  TASK_DISPLAY_FIELD_LABELS,
  TASK_DISPLAY_FIELDS,
  type TaskDisplayField,
  type TaskSwimlaneProjects,
  type TaskSwimlanes,
} from "@pi-lab/local-db/editor-settings"
import { Button } from "@pi-lab/ui"
import { SlidersHorizontal } from "lucide-react"
import { type ReactNode, useRef, useState } from "react"
import { usePopupDismiss } from "../../../../../components/usePopupDismiss"
import { useTranslate } from "../../../../../i18n/language"

/** `shown` with `field` switched on or off, in the canonical field order. */
export function toggleDisplayField(
  shown: readonly TaskDisplayField[],
  field: TaskDisplayField,
): TaskDisplayField[] {
  const on = shown.includes(field)
  return TASK_DISPLAY_FIELDS.filter((candidate) =>
    candidate === field ? !on : shown.includes(candidate),
  )
}

/** The fields as round toggle chips: dark when shown. Used by the Display panel and Settings > Tasks. */
export function DisplayFieldChips({
  shown,
  disabled,
  onChange,
}: {
  shown: readonly TaskDisplayField[]
  disabled: boolean
  onChange: (fields: TaskDisplayField[]) => void
}) {
  const t = useTranslate()
  return (
    <div className="flex flex-wrap gap-1.5" data-testid="task-display-fields">
      {TASK_CARD_FIELDS.map((field) => {
        const on = shown.includes(field)
        return (
          <button
            key={field}
            type="button"
            aria-pressed={on}
            disabled={disabled}
            onClick={() => onChange(toggleDisplayField(shown, field))}
            className={
              on
                ? "rounded-full border border-foreground bg-foreground px-2.5 py-0.5 text-background text-xs disabled:opacity-50"
                : "rounded-full border border-border px-2.5 py-0.5 text-muted-foreground text-xs hover:text-foreground disabled:opacity-50"
            }
          >
            {t(TASK_DISPLAY_FIELD_LABELS[field])}
          </button>
        )
      })}
    </div>
  )
}

/**
 * A checkbox per column of the board by status. The last shown column can't be
 * unchecked, so the board always has a column.
 */
function BoardColumnChecks({
  shown,
  disabled,
  onChange,
}: {
  shown: readonly TaskDisplayField[]
  disabled: boolean
  onChange: (fields: TaskDisplayField[]) => void
}) {
  const t = useTranslate()
  const shownColumns = shown.filter(isTaskBoardColumn)
  return (
    <fieldset aria-label={t("Board columns")} className="flex flex-col gap-1">
      {TASK_BOARD_COLUMNS.map((column) => {
        const on = shown.includes(column)
        return (
          <label key={column} className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={on}
              disabled={disabled || (on && shownColumns.length === 1)}
              onChange={() => onChange(toggleDisplayField(shown, column))}
            />
            {t(TASK_DISPLAY_FIELD_LABELS[column])}
          </label>
        )
      })}
    </fieldset>
  )
}

/** The swimlane options of the Display panel: the projects to list and the saved choice. */
export interface SwimlaneMenu {
  value: TaskSwimlanes
  /** Every listed project, in board order. */
  projects: { id: string; name: string }[]
  onChange: (value: TaskSwimlanes) => void
}

const SWIMLANE_PROJECT_LABELS: Record<TaskSwimlaneProjects, string> = {
  withTasks: "Projects with tasks",
  all: "All projects",
  chosen: "Chosen projects",
}

/** `ids` with `id` added or removed. */
function toggleId(ids: readonly string[], id: string): string[] {
  return ids.includes(id) ? ids.filter((candidate) => candidate !== id) : [...ids, id]
}

/**
 * "Swimlanes by project" and, when on, which projects get a lane, a checkbox
 * per project for Chosen projects, and the hidden lanes with a Show button each.
 */
function SwimlaneOptions({ menu, disabled }: { menu: SwimlaneMenu; disabled: boolean }) {
  const t = useTranslate()
  const { value, projects, onChange } = menu
  const hidden = projects.filter((project) => value.hidden.includes(project.id))
  return (
    <div className="flex flex-col gap-1.5">
      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={value.on}
          disabled={disabled}
          onChange={() => onChange({ ...value, on: !value.on })}
        />
        {t("Swimlanes by project")}
      </label>
      {value.on ? (
        <>
          <fieldset aria-label={t("Lanes")} className="flex flex-col gap-1 pl-5">
            {(Object.keys(SWIMLANE_PROJECT_LABELS) as TaskSwimlaneProjects[]).map((choice) => (
              <label key={choice} className="flex items-center gap-2 text-sm">
                <input
                  type="radio"
                  name="task-swimlane-projects"
                  checked={value.projects === choice}
                  disabled={disabled}
                  onChange={() => onChange({ ...value, projects: choice })}
                />
                {t(SWIMLANE_PROJECT_LABELS[choice])}
              </label>
            ))}
          </fieldset>
          {value.projects === "chosen" ? (
            <fieldset
              aria-label={t("Projects in lanes")}
              className="flex max-h-40 flex-col gap-1 overflow-y-auto pl-10"
            >
              {projects.map((project) => (
                <label key={project.id} className="flex min-w-0 items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={value.chosen.includes(project.id)}
                    disabled={disabled}
                    onChange={() =>
                      onChange({ ...value, chosen: toggleId(value.chosen, project.id) })
                    }
                  />
                  <span className="truncate">{project.name}</span>
                </label>
              ))}
            </fieldset>
          ) : null}
          {hidden.length > 0 ? (
            <fieldset aria-label={t("Hidden lanes")} className="flex flex-col gap-1">
              <span className="text-muted-foreground text-xs">{t("Hidden lanes")}</span>
              {hidden.map((project) => (
                <div key={project.id} className="flex min-w-0 items-center gap-2 text-sm">
                  <span className="min-w-0 flex-1 truncate">{project.name}</span>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-6 px-2 text-xs"
                    disabled={disabled}
                    aria-label={t("Show {project} lane").replace("{project}", project.name)}
                    onClick={() =>
                      onChange({ ...value, hidden: toggleId(value.hidden, project.id) })
                    }
                  >
                    {t("Show")}
                  </Button>
                </div>
              ))}
            </fieldset>
          ) : null}
        </>
      ) : null}
    </div>
  )
}

/** The Split by state option of the Display panel: the saved choice. */
export interface SplitByStateMenu {
  value: boolean
  onChange: (value: boolean) => void
}

/**
 * The Display button of the Tasks header and its panel: Group by (`groupBy`),
 * the board's columns (board by status only, `columns`), the swimlanes (board by
 * status with All projects, `swimlanes`), Split by state (board by headings,
 * `splitByState`) and the fields shown on
 * rows and cards. With a project chosen the fields are
 * that project's own; with All projects they are the default of every project.
 */
export function DisplayMenu({
  filters,
  filtered,
  groupBy,
  columns,
  swimlanes,
  splitByState,
  shown,
  allProjects,
  saving,
  onChange,
}: {
  filters: ReactNode
  filtered: boolean
  groupBy: ReactNode
  /** The board by status is shown: the panel has a checkbox per column. */
  columns: boolean
  /** The swimlane options, or null when the board can't have swimlanes. */
  swimlanes: SwimlaneMenu | null
  /** The Split by state option, or null when the board by headings is not shown. */
  splitByState: SplitByStateMenu | null
  shown: readonly TaskDisplayField[]
  allProjects: boolean
  /** A change is being saved: the toggles wait, so two quick clicks do not overwrite each other. */
  saving: boolean
  onChange: (fields: TaskDisplayField[]) => void
}) {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement | null>(null)
  usePopupDismiss(open, [rootRef], () => setOpen(false))
  return (
    <div ref={rootRef} className="relative @max-[560px]/tasks:static">
      <Button
        variant="outline"
        size="sm"
        title={t("Display")}
        aria-label={t("Display")}
        aria-expanded={open}
        aria-haspopup="dialog"
        data-feature-help={t("Choose the grouping and the fields shown on rows and cards")}
        onClick={() => setOpen((current) => !current)}
        className="relative size-7 p-0"
      >
        <SlidersHorizontal className="size-3.5" />
        {filtered && (
          <span className="absolute top-0.5 right-0.5 size-1.5 rounded-full bg-primary" />
        )}
      </Button>
      {open ? (
        <section
          role="dialog"
          aria-label={t("Display")}
          data-testid="tasks-display-panel"
          className="absolute top-full right-0 z-30 mt-1 flex max-h-[65vh] w-72 @max-[560px]/tasks:max-w-full flex-col gap-3.5 overflow-y-auto rounded-lg border border-border bg-popover p-4 text-popover-foreground shadow-lg"
        >
          <h2 className="font-semibold text-sm">{t("Display")}</h2>
          <div className="flex flex-wrap items-center gap-1.5">{filters}</div>
          <div className="flex flex-col gap-1.5">
            <span className="text-muted-foreground text-xs">{t("Group by")}</span>
            {groupBy}
          </div>
          {columns ? (
            <div className="flex flex-col gap-1.5">
              <span className="text-muted-foreground text-xs">{t("Board columns")}</span>
              <BoardColumnChecks shown={shown} disabled={saving} onChange={onChange} />
            </div>
          ) : null}
          {swimlanes ? <SwimlaneOptions menu={swimlanes} disabled={saving} /> : null}
          {splitByState ? (
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={splitByState.value}
                disabled={saving}
                onChange={() => splitByState.onChange(!splitByState.value)}
              />
              {t("Split by state")}
            </label>
          ) : null}
          <div className="flex flex-col gap-2">
            <span className="text-muted-foreground text-xs">{t("Shown on rows and cards")}</span>
            <DisplayFieldChips shown={shown} disabled={saving} onChange={onChange} />
          </div>
          <p className="text-muted-foreground text-xs leading-relaxed">
            {allProjects
              ? t(
                  "With All projects, this changes the default for every project, as in Settings > Tasks.",
                )
              : t(
                  "This changes this project only. The default for every project is in Settings > Tasks.",
                )}
          </p>
        </section>
      ) : null}
    </div>
  )
}
