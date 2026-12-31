import { Button } from "@pi-lab/ui"
import { ListFilter, Plus, X } from "lucide-react"
import { useRef, useState } from "react"
import { useTranslate } from "../../i18n/language"
import { usePopupDismiss } from "../usePopupDismiss"
import {
  FILTER_FIELDS,
  FILTER_OPS,
  type Filter,
  type FilterField,
  type FilterOp,
  FLAGS,
  isSet,
  newFilter,
} from "./experimentTable"

const field =
  "h-7 min-w-0 rounded-md border border-border bg-background px-1.5 text-xs text-foreground focus-visible:ring-1 focus-visible:ring-ring"

/** The value of one condition: toggles for a choice, else one typed value. */
function FilterValue({
  filter,
  choices,
  onChange,
}: {
  filter: Filter
  choices: readonly string[]
  onChange: (values: string[]) => void
}) {
  const t = useTranslate()
  const { kind } = FILTER_FIELDS[filter.field]
  if (kind === "choice")
    return (
      <div className="flex min-w-0 flex-1 flex-wrap gap-1">
        {choices.map((choice) => {
          const on = filter.values.includes(choice)
          return (
            <button
              key={choice}
              type="button"
              aria-pressed={on}
              className="rounded-full border border-border px-2 py-0.5 text-muted-foreground hover:text-foreground aria-pressed:border-foreground aria-pressed:bg-foreground aria-pressed:text-background"
              onClick={() =>
                onChange(
                  on ? filter.values.filter((v) => v !== choice) : [...filter.values, choice],
                )
              }
            >
              {filter.field === "flag"
                ? t(FLAGS.find(({ id }) => id === choice)?.label ?? choice)
                : choice}
            </button>
          )
        })}
      </div>
    )
  return (
    <input
      className={`${field} flex-1`}
      type={kind}
      aria-label={t("value")}
      value={filter.values[0] ?? ""}
      onChange={(event) => onChange(event.target.value ? [event.target.value] : [])}
    />
  )
}

/** Conditions on the table's columns. A row is shown when all of them match. */
export function FilterButton({
  filters,
  choices,
  onChange,
}: {
  filters: Filter[]
  /** The values found in each choice column. */
  choices: Record<"status" | "machine" | "flag", readonly string[]>
  onChange: (filters: Filter[]) => void
}) {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  usePopupDismiss(open, [root], () => setOpen(false))
  const count = filters.filter(isSet).length
  const change = (index: number, next: Filter) =>
    onChange(filters.map((filter, i) => (i === index ? next : filter)))
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: Escape closes the panel, not the window around it.
    <div
      ref={root}
      className="relative shrink-0"
      onKeyDown={(event) => {
        if (open && event.key === "Escape") event.preventDefault()
      }}
    >
      <Button
        variant="outline"
        size="sm"
        aria-expanded={open}
        onClick={() => {
          if (!open && !filters.length) onChange([newFilter("status")])
          setOpen(!open)
        }}
      >
        <ListFilter className="size-3.5" aria-hidden />
        {t("Filter")}
        {count > 0 && (
          <span className="rounded-full bg-foreground px-1.5 text-[10px] text-background tabular-nums">
            {count}
          </span>
        )}
      </Button>
      {open && (
        <div
          role="dialog"
          aria-label={t("Filter")}
          className="absolute right-0 z-30 mt-1 flex w-[28rem] max-w-[80vw] flex-col gap-2 rounded-lg border border-border bg-popover p-3 text-popover-foreground shadow-xl"
        >
          {filters.map((filter, index) => (
            <div
              // biome-ignore lint/suspicious/noArrayIndexKey: a condition has no identity beyond its place
              key={index}
              data-testid="experiment-filter"
              className="flex items-start gap-1.5"
            >
              <select
                className={`${field} w-28`}
                aria-label={t("Column")}
                value={filter.field}
                onChange={(event) => change(index, newFilter(event.target.value as FilterField))}
              >
                {Object.entries(FILTER_FIELDS).map(([value, { label }]) => (
                  <option key={value} value={value}>
                    {t(label)}
                  </option>
                ))}
              </select>
              <select
                className={`${field} w-28`}
                aria-label={t("Condition")}
                value={filter.op}
                onChange={(event) =>
                  change(index, { ...filter, op: event.target.value as FilterOp })
                }
              >
                {FILTER_OPS[FILTER_FIELDS[filter.field].kind].map((op) => (
                  <option key={op} value={op}>
                    {t(op)}
                  </option>
                ))}
              </select>
              <FilterValue
                filter={filter}
                choices={
                  filter.field === "status" || filter.field === "machine" || filter.field === "flag"
                    ? choices[filter.field]
                    : []
                }
                onChange={(values) => change(index, { ...filter, values })}
              />
              <button
                type="button"
                aria-label={t("Remove filter")}
                title={t("Remove filter")}
                className="rounded p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                onClick={() => onChange(filters.filter((_, i) => i !== index))}
              >
                <X className="size-3.5" aria-hidden />
              </button>
            </div>
          ))}
          <div className="flex justify-between">
            <Button
              variant="ghost"
              size="sm"
              onClick={() => onChange([...filters, newFilter("status")])}
            >
              <Plus className="size-3.5" aria-hidden />
              {t("Add filter")}
            </Button>
            {filters.length > 0 && (
              <Button variant="ghost" size="sm" onClick={() => onChange([])}>
                {t("Clear all")}
              </Button>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
