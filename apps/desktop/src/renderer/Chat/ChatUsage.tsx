import { useEffect, useState } from "react"
import type { Event, PlanLimits } from "../../main/chat/structured/protocol"
import { useInterfaceLanguage, useTranslate } from "../i18n/language"

/** Show as many values and reset times as fit the footer. The tooltip has all of them. */
export function ChatUsage({
  usage,
  limits,
}: {
  usage: Extract<Event, { type: "usage" }> | undefined
  limits: PlanLimits | undefined
}) {
  const t = useTranslate()
  const [language] = useInterfaceLanguage()
  const [clock, tick] = useState(Date.now)
  const now = Math.max(clock, Date.now())
  const parts: { label: string; reset?: string }[] = []
  let nextReset = Number.POSITIVE_INFINITY
  const { context, limit } = usage ?? {}
  if (context != null && Number.isFinite(context) && context >= 0 && limit && limit > 0) {
    parts.push({
      label: t("Context {percent}% used").replace(
        "{percent}",
        String(Math.round((100 * context) / limit)),
      ),
    })
  }
  for (const kind of ["session", "weekly"] as const) {
    const quota = limits?.[kind]
    if (!quota || !Number.isFinite(quota.used) || quota.used < 0) continue
    const { used, resetsAt } = quota
    let reset: string | undefined
    if (resetsAt && Number.isFinite(resetsAt)) {
      if (resetsAt <= now) continue
      nextReset = Math.min(nextReset, resetsAt)
      const time = new Date(resetsAt).toLocaleString(language, {
        weekday: kind === "weekly" ? "short" : undefined,
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
      })
      reset = t("resets {time}").replace("{time}", time)
    }
    const template = kind === "session" ? t("session {percent}% left") : t("weekly {percent}% left")
    parts.push({
      label: template.replace("{percent}", String(Math.max(0, Math.round(100 - used)))),
      reset,
    })
  }
  useEffect(() => {
    if (nextReset - clock > 2_147_483_647) return
    const timer = setTimeout(() => tick(Date.now()), Math.max(1, nextReset - Date.now()))
    return () => clearTimeout(timer)
  }, [nextReset, clock])
  if (!parts.length) return null
  const title = parts.map(({ label, reset }) => (reset ? `${label} (${reset})` : label)).join(" · ")
  return (
    <div className="@container/usage min-w-[10em] flex-1 text-end">
      <span
        data-testid="chat-usage"
        title={title}
        className="inline-block max-w-full truncate align-bottom text-muted-foreground/75 tabular-nums"
      >
        {parts.map(({ label, reset }, index) => (
          <span
            key={label}
            className={
              index === 0
                ? undefined
                : index === 1
                  ? "hidden @[17em]/usage:inline"
                  : "hidden @[27em]/usage:inline"
            }
          >
            {index > 0 && " · "}
            {label}
            {reset && <span className="hidden @[46em]/usage:inline"> ({reset})</span>}
          </span>
        ))}
      </span>
    </div>
  )
}
