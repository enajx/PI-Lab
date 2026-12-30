import { cn } from "@pi-lab/ui"
import { Coffee } from "lucide-react"
import { useTranslate } from "../i18n/language"
import { useServerOnLinux } from "../trpc/serverCapabilities"
import { type CaffeineMode, useCaffeine } from "./useCaffeine"

const MODE_LABELS: Record<CaffeineMode, string> = {
  off: "Off",
  on: "On",
  auto: "Auto",
}

export function nextCaffeineMode(mode: CaffeineMode): CaffeineMode {
  if (mode === "off") return "on"
  if (mode === "on") return "auto"
  return "off"
}

/** Shared title-bar control rendered by every app route header; hidden for a Linux server. */
export function CaffeineControl({ className }: { className?: string }) {
  return useServerOnLinux() ? null : <CaffeineButton className={className} />
}

function CaffeineButton({ className }: { className: string | undefined }) {
  const t = useTranslate()
  const { status, setMode, isChanging } = useCaffeine()
  const nextMode = nextCaffeineMode(status.mode)
  const modeLabel = MODE_LABELS[status.mode]
  const nextLabel = MODE_LABELS[nextMode]
  const title = t("Prevent the computer from sleeping.")
  const ariaLabel = `${t("Caffeine")} ${t(modeLabel)}: ${t("Prevent the computer from sleeping. Click to switch to")} ${t(nextLabel)}.`

  return (
    <button
      type="button"
      data-testid="caffeine-control"
      data-mode={status.mode}
      data-held={status.held}
      aria-label={ariaLabel}
      title={title}
      disabled={isChanging}
      onClick={() => setMode(nextMode)}
      className={cn(
        "caffeine-control app-no-drag inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md border px-2 text-xs transition-colors disabled:opacity-60",
        status.mode === "off" && "border-border text-muted-foreground hover:text-hover-foreground",
        status.mode === "on" &&
          "border-border bg-muted/50 text-foreground hover:bg-muted hover:text-hover-foreground",
        status.mode === "auto" &&
          "border-border bg-muted/50 text-foreground hover:bg-muted hover:text-hover-foreground",
        className,
      )}
      data-feature-label={t("Caffeine")}
      data-feature-help={title}
    >
      <Coffee className="size-4" />
      <span>{t(modeLabel)}</span>
    </button>
  )
}
