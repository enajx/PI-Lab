import { Button, cn } from "@pi-lab/ui"
import { ChevronUp, Mic } from "lucide-react"
import { createContext, type RefObject, useContext, useId, useRef, useState } from "react"
import { usePopupDismiss } from "../components/usePopupDismiss"
import { useTranslate } from "../i18n/language"
import { WindowNotice } from "../notifications/WindowNotice"
import { formatBinding, useShortcutBindings } from "../shortcuts/shortcuts"
import type { DictationState } from "./dictationMachine"

interface DictationControls {
  ready: boolean
  bundled: boolean
  models: readonly { key: string; name: string; installed: boolean }[]
  selected: string | null
  phase: DictationState["phase"]
  error: string | null
  selecting: boolean
  toggle: (scope: HTMLElement | null) => boolean
  select: (key: string) => void
  openSettings: () => void
}

export const DictationControlsContext = createContext<DictationControls | null>(null)

/** The footer and the input area of each agent session share the same dictation controls. */
export function DictationShortcut({
  testId,
  scope,
}: {
  testId: string
  scope?: RefObject<HTMLElement | null>
}) {
  const controls = useContext(DictationControlsContext)
  const t = useTranslate()
  const { bindingFor } = useShortcutBindings()
  const popup = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const popupId = useId()
  const [open, setOpen] = useState(false)
  const [missingTarget, setMissingTarget] = useState(false)
  usePopupDismiss(open, [popup], () => setOpen(false))
  if (!controls) return null
  const installed = controls.models.filter((model) => model.installed)
  const selected = installed.find((model) => model.key === controls.selected)
  const listening = controls.phase === "listening"
  const label = t("Dictation")
  const binding = formatBinding(bindingFor("dictation-toggle"))
  const showStart = controls.ready && controls.bundled && installed.length > 0
  const toggle = (): void => {
    if (controls.toggle(scope?.current ?? null)) {
      setOpen(false)
    } else {
      setMissingTarget(true)
    }
  }
  return (
    <div ref={popup} className="relative inline-flex min-w-0 shrink-0 items-center">
      <button
        ref={trigger}
        type="button"
        data-testid={testId}
        aria-label={selected ? `${label}, ${selected.name}` : label}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? popupId : undefined}
        data-feature-label={label}
        data-feature-help={t("Start dictation or choose a speech model.")}
        title={`${label} ${binding}`}
        onClick={() => {
          setMissingTarget(false)
          setOpen((current) => !current)
        }}
        className={cn(
          "inline-flex items-center gap-1 rounded px-1 py-0.5 hover:bg-muted hover:text-foreground",
          scope ? "text-muted-foreground/75" : "text-muted-foreground",
        )}
      >
        <Mic className="size-3 shrink-0" aria-hidden />
        {selected?.name ?? label}
        <ChevronUp className="size-3 shrink-0" aria-hidden />
      </button>
      {open ? (
        <div
          id={popupId}
          role="dialog"
          aria-label={label}
          onKeyDown={(event) => {
            if (event.key === "Escape") trigger.current?.focus()
          }}
          className="absolute end-0 bottom-full z-50 mb-1 flex w-60 flex-col gap-2 rounded-lg border border-border bg-popover p-3 text-popover-foreground text-xs shadow-lg"
        >
          {showStart ? (
            <>
              <Button
                type="button"
                size="sm"
                disabled={controls.selecting || (!listening && controls.phase !== "idle")}
                onClick={toggle}
              >
                {listening ? t("Stop dictation") : t("Start dictation")}
                <kbd className="ms-auto font-mono text-xs" aria-hidden>
                  {binding}
                </kbd>
              </Button>
              <label className="flex items-center justify-between gap-2">
                {t("Dictation model")}
                <select
                  className="min-w-0 max-w-32 rounded border border-border bg-background px-1 py-1"
                  value={selected?.key ?? ""}
                  disabled={controls.selecting || controls.phase !== "idle"}
                  onChange={(event) => controls.select(event.target.value)}
                >
                  {selected ? null : (
                    <option value="" disabled>
                      {t("Choose model")}
                    </option>
                  )}
                  {installed.map((model) => (
                    <option key={model.key} value={model.key}>
                      {model.name}
                    </option>
                  ))}
                </select>
              </label>
            </>
          ) : null}
          {missingTarget ? (
            <p role="alert">{t("Focus a terminal, editor or agent message first.")}</p>
          ) : null}
          {controls.error ? (
            <WindowNotice role="alert" testId="dictation-shortcut-error" message={controls.error} />
          ) : null}
          <Button
            type="button"
            size="sm"
            variant={showStart ? "outline" : "default"}
            onClick={() => {
              setOpen(false)
              controls.openSettings()
            }}
          >
            {controls.ready && !showStart ? t("Set up dictation") : t("Dictation settings")}
          </Button>
        </div>
      ) : null}
    </div>
  )
}
