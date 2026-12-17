import {
  isTaskBoardColumn,
  TASK_BOARD_COLUMNS,
  TASK_CARD_FIELDS,
  TASK_DISPLAY_FIELD_LABELS,
  TASK_DISPLAY_FIELDS,
  type TaskDisplayField,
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

/**
 * The Display button of the Tasks header and its panel: Group by (`groupBy`),
 * the board's columns (board by status only, `columns`) and the fields shown on
 * rows and cards. With a project chosen the fields are
 * that project's own; with All projects they are the default of every project.
 */
export function DisplayMenu({
  groupBy,
  columns,
  shown,
  allProjects,
  saving,
  onChange,
}: {
  groupBy: ReactNode
  /** The board by status is shown: the panel has a checkbox per column. */
  columns: boolean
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
    <div ref={rootRef} className="relative">
      <Button
        variant="outline"
        size="sm"
        aria-expanded={open}
        aria-haspopup="dialog"
        data-feature-help={t("Choose the grouping and the fields shown on rows and cards")}
        onClick={() => setOpen((current) => !current)}
        className="h-8 gap-1.5"
      >
        <SlidersHorizontal className="size-3.5" />
        {t("Display")}
      </Button>
      {open ? (
        <section
          role="dialog"
          aria-label={t("Display")}
          data-testid="tasks-display-panel"
          className="absolute top-full right-0 z-30 mt-1 flex w-72 flex-col gap-3.5 rounded-lg border border-border bg-popover p-4 text-popover-foreground shadow-lg"
        >
          <h2 className="font-semibold text-sm">{t("Display")}</h2>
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
