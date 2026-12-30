import { cn } from "@pi-lab/ui"

/** The on/off control used by Settings rows and the setup wizard. */
export function Switch({
  testId,
  label,
  help,
  checked,
  disabled,
  onChange,
}: {
  testId: string
  /** Translated name for screen readers and the feature help box. */
  label: string | undefined
  help: string | undefined
  checked: boolean
  disabled: boolean
  onChange: (next: boolean) => void
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      data-feature-label={label}
      data-feature-help={help}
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
  )
}
