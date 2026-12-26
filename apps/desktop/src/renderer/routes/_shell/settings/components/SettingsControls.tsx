import { cn } from "@pi-lab/ui"
import { type ReactNode, useId } from "react"
import { useTranslate } from "../../../../i18n/language"

function translated(node: ReactNode, t: (english: string) => string): ReactNode {
  return typeof node === "string" ? t(node) : node
}

/** A titled settings section with its rows in a bordered, divided card. */
export function SettingsSection({
  title,
  description,
  testId,
  children,
}: {
  title: string
  description?: ReactNode
  testId?: string
  children: ReactNode
}) {
  const t = useTranslate()
  return (
    <section data-testid={testId} className="flex max-w-2xl flex-col gap-4">
      <div className="flex flex-col gap-1">
        <h2 className="font-semibold text-base text-foreground">{t(title)}</h2>
        {description ? (
          <p className="text-muted-foreground text-sm">{translated(description, t)}</p>
        ) : null}
      </div>
      <div className="flex flex-col divide-y divide-border rounded-lg border border-border">
        {children}
      </div>
    </section>
  )
}

/** A label + supporting text on the left of a settings row. */
/** A setting row's label and description, translated. */
export function FieldLabel({ label, description }: { label: ReactNode; description?: ReactNode }) {
  const t = useTranslate()
  return (
    <div className="flex min-w-0 flex-col">
      <span className="text-foreground text-sm">{translated(label, t)}</span>
      {description ? (
        <span className="text-muted-foreground text-xs">{translated(description, t)}</span>
      ) : null}
    </div>
  )
}

/** An on/off switch row. */
export function ToggleField({
  testId,
  label,
  description,
  checked,
  onChange,
  disabled,
}: {
  testId: string
  label: ReactNode
  description?: ReactNode
  checked: boolean
  onChange: (next: boolean) => void
  disabled?: boolean
}) {
  const t = useTranslate()
  return (
    <div className="flex items-center justify-between gap-4 px-4 py-3">
      <FieldLabel label={label} description={description} />
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={typeof label === "string" ? t(label) : undefined}
        data-feature-label={typeof label === "string" ? t(label) : undefined}
        data-feature-help={typeof description === "string" ? t(description) : undefined}
        data-testid={testId}
        data-checked={checked}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={cn(
          "relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors",
          checked ? "bg-primary" : "bg-muted",
          disabled ? "opacity-50" : "",
        )}
      >
        <span
          className={cn(
            "inline-block size-4 transform rounded-full bg-background shadow transition-transform",
            checked ? "translate-x-4" : "translate-x-0.5",
          )}
        />
      </button>
    </div>
  )
}

/** A labelled multi-line text row. The value is committed on change (controlled). */
export function TextAreaField({
  testId,
  label,
  description,
  value,
  placeholder,
  onChange,
}: {
  testId: string
  label: ReactNode
  description?: ReactNode
  value: string
  placeholder?: string
  onChange: (next: string) => void
}) {
  const t = useTranslate()
  return (
    <div className="flex flex-col gap-2 px-4 py-3">
      <FieldLabel label={label} description={description} />
      <textarea
        data-testid={testId}
        aria-label={typeof label === "string" ? t(label) : undefined}
        data-feature-label={typeof label === "string" ? t(label) : undefined}
        data-feature-help={typeof description === "string" ? t(description) : undefined}
        value={value}
        placeholder={placeholder ? t(placeholder) : undefined}
        rows={3}
        onChange={(event) => onChange(event.target.value)}
        className="w-full resize-y rounded-md border border-border bg-background px-2 py-1.5 text-foreground text-sm outline-none"
      />
    </div>
  )
}

/** A single option in a {@link SelectField}. */
type SelectOption = { value: string; label: string }

/**
 * A labelled native select row. Pass a flat `options` list, or `groups` to render
 * `<optgroup>` blocks (used by the editor theme picker to split Light/Dark); when
 * both are given, `groups` wins.
 */
export function SelectField({
  testId,
  label,
  description,
  value,
  options,
  groups,
  disabled,
  onChange,
}: {
  testId: string
  label: ReactNode
  description?: ReactNode
  value: string
  options?: SelectOption[]
  groups?: { label: string; options: SelectOption[] }[]
  disabled?: boolean
  onChange: (next: string) => void
}) {
  const t = useTranslate()
  return (
    <div className="flex items-center justify-between gap-4 px-4 py-3">
      <FieldLabel label={label} description={description} />
      <select
        data-testid={testId}
        aria-label={typeof label === "string" ? t(label) : undefined}
        data-feature-label={typeof label === "string" ? t(label) : undefined}
        data-feature-help={typeof description === "string" ? t(description) : undefined}
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
        className="shrink-0 rounded-md border border-border bg-background px-2 py-1 text-foreground text-sm outline-none disabled:opacity-50"
      >
        {groups
          ? groups.map((group) => (
              <optgroup key={group.label} label={t(group.label)}>
                {group.options.map((option) => (
                  <option key={option.value} value={option.value}>
                    {t(option.label)}
                  </option>
                ))}
              </optgroup>
            ))
          : (options ?? []).map((option) => (
              <option key={option.value} value={option.value}>
                {t(option.label)}
              </option>
            ))}
      </select>
    </div>
  )
}

/** A labelled single-line text row. The value is committed on change (controlled). */
export function TextField({
  testId,
  label,
  description,
  value,
  placeholder,
  suggestions,
  onChange,
}: {
  testId: string
  label: ReactNode
  description?: ReactNode
  value: string
  placeholder?: string
  /** Values offered in a list under the input (a datalist); typing any other value stays possible. */
  suggestions?: string[]
  onChange: (next: string) => void
}) {
  const t = useTranslate()
  const listId = useId()
  return (
    <div className="flex items-center justify-between gap-4 px-4 py-3">
      <FieldLabel label={label} description={description} />
      {suggestions ? (
        <datalist id={listId} data-testid={`${testId}-suggestions`}>
          {suggestions.map((suggestion) => (
            <option key={suggestion} value={suggestion} />
          ))}
        </datalist>
      ) : null}
      <input
        type="text"
        list={suggestions ? listId : undefined}
        data-testid={testId}
        aria-label={typeof label === "string" ? t(label) : undefined}
        data-feature-label={typeof label === "string" ? t(label) : undefined}
        data-feature-help={typeof description === "string" ? t(description) : undefined}
        value={value}
        placeholder={placeholder ? t(placeholder) : undefined}
        onChange={(event) => onChange(event.target.value)}
        className="w-56 shrink-0 rounded-md border border-border bg-background px-2 py-1 text-foreground text-sm outline-none"
      />
    </div>
  )
}
