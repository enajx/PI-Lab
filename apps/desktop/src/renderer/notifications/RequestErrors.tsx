import { WindowNotice } from "./WindowNotice"

interface RequestState {
  error: { message: string } | null
  submittedAt?: number
}

/** Each request can fail independently. A new submission can report the same error again. */
export function RequestErrors({
  requests,
  testId,
  format,
}: {
  requests: Record<string, RequestState>
  testId: string
  format?: (message: string) => string
}) {
  // A nested mutation can propagate the same error to its caller.
  const shown = new Set<RequestState["error"]>()
  return Object.entries(requests).map(([name, { error, submittedAt }]) => {
    if (!error || shown.has(error)) return null
    shown.add(error)
    return (
      <WindowNotice
        key={`${name}:${submittedAt}`}
        role="alert"
        testId={testId}
        message={format ? format(error.message) : error.message}
      />
    )
  })
}
