import { createContext, useState } from "react"
import { translateKnownError } from "../../../../../i18n/errors"
import { useInterfaceLanguage } from "../../../../../i18n/language"
import { WindowNotice } from "../../../../../notifications/WindowNotice"

/** The nearest board or task view reports actions from its menus and fields. */
export const ReportTaskFailure = createContext<(cause: unknown) => void>((cause) => {
  console.warn("Task action failed:", cause)
})

/** Show one notice for a rejected action, even if it involved several mutations.
 * Each attempt gets a new notice, including a retry with the same error. */
export function useTaskFailure(testId: string) {
  const [language] = useInterfaceLanguage()
  const [failure, setFailure] = useState<{ attempt: number; message: string } | null>(null)
  const report = (cause: unknown) => {
    if (cause === null) {
      setFailure(null)
      return
    }
    console.warn("Task action failed:", cause)
    const message = cause instanceof Error ? cause.message : String(cause)
    setFailure((previous) => ({ attempt: (previous?.attempt ?? 0) + 1, message }))
  }
  const notice = failure && (
    <WindowNotice
      key={failure.attempt}
      role="alert"
      message={translateKnownError(language, failure.message)}
      testId={testId}
    />
  )
  return { report, notice }
}
