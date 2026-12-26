import { useLayoutEffect, useRef } from "react"

/** Edit a tab or row label in place. Escape or leaving the edit cancels it. */
export function InlineName({
  label,
  name,
  file,
  pending,
  onChange,
  onSave,
  onCancel,
}: {
  label: string
  name: string
  file: boolean
  pending: boolean
  onChange: (name: string) => void
  onSave: () => void
  onCancel: () => void
}) {
  const input = useRef<HTMLInputElement>(null)
  useLayoutEffect(() => {
    const field = input.current
    if (!field) return
    field.focus()
    const dot = file ? field.value.lastIndexOf(".") : -1
    field.setSelectionRange(0, dot > 0 ? dot : field.value.length)
  }, [file])
  return (
    <input
      ref={input}
      aria-label={label}
      className="h-6 w-36 min-w-24 max-w-full rounded border border-ring bg-background px-1.5 text-foreground text-xs outline-none"
      readOnly={pending}
      value={name}
      maxLength={file ? undefined : 120}
      onChange={(event) => onChange(event.target.value)}
      onBlur={() => {
        if (!pending) onCancel()
      }}
      onPointerDown={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        event.stopPropagation()
        if (pending || event.nativeEvent.isComposing) return
        if (event.key === "Escape") {
          event.preventDefault()
          onCancel()
        } else if (event.key === "Enter") {
          event.preventDefault()
          if (name.trim()) onSave()
        }
      }}
    />
  )
}
