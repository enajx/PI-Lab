import { useEffect, useState } from "react"
import { useTranslate } from "../../i18n/language"
import { WindowNotice } from "../../notifications/WindowNotice"

/** Warnings already announced since the app started. The panels read again every few seconds. */
const announced = new Set<string>()
const MAX_DETAILS = 3

/** Announce each problem with the results once, in a notice that disappears by itself. */
export function ResultWarnings({ warnings }: { warnings: readonly string[] }) {
  const t = useTranslate()
  const [fresh, setFresh] = useState<string[]>([])
  useEffect(() => {
    const added = [...new Set(warnings)].filter((warning) => !announced.has(warning))
    if (!added.length) return
    for (const warning of added) announced.add(warning)
    setFresh(added)
  }, [warnings])
  if (!fresh.length) return null
  return (
    <WindowNotice
      role="status"
      testId="experiment-warnings"
      message={[
        `${t("Some results are unavailable")} (${fresh.length})`,
        ...fresh.slice(0, MAX_DETAILS),
      ].join("\n")}
    />
  )
}
