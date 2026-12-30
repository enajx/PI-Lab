import { useId } from "react"

/** A single tab stop with native arrow keys and a full-size hit area for each segment. */
export function SegmentedToggle<const T extends string>({
  testIdPrefix,
  selected,
  options,
  onSelect,
}: {
  testIdPrefix: string
  selected: T
  options: { value: T; label: string; disabled?: boolean }[]
  onSelect: (value: T) => void
}) {
  const name = useId()
  return (
    <div className="grid min-h-8 grid-cols-2 gap-0.5 rounded-md border border-border bg-muted/60 p-0.5 in-data-compact:min-h-7 in-data-compact:grid-cols-[repeat(2,minmax(max-content,1fr))]">
      {options.map(({ value, label, disabled }) => (
        <label key={value} className="relative flex min-w-0">
          <input
            type="radio"
            name={name}
            aria-label={label}
            data-testid={`${testIdPrefix}-${value}`}
            checked={selected === value}
            onChange={() => onSelect(value)}
            disabled={disabled}
            className="peer absolute inset-0 size-full cursor-pointer opacity-0 disabled:cursor-not-allowed"
          />
          <span className="pointer-events-none flex w-full items-center justify-center rounded px-1 py-1 in-data-compact:py-0 text-center text-muted-foreground peer-checked:bg-primary peer-checked:font-medium peer-checked:text-primary-foreground peer-checked:shadow-sm peer-[:enabled:hover:not(:checked)]:text-foreground peer-disabled:opacity-40 peer-focus-visible:outline-2 peer-focus-visible:outline-ring">
            {label}
          </span>
        </label>
      ))}
    </div>
  )
}
