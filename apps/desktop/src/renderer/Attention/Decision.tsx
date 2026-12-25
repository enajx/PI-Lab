import { cn, Input } from "@pi-lab/ui"
import { type KeyboardEvent, useEffect, useRef, useState } from "react"
import { useTranslate } from "../i18n/language"
import { WindowNotice } from "../notifications/WindowNotice"
import { formatBinding, getBinding } from "../shortcuts/shortcuts"
import type { MachineItem } from "./attentionList"
import { snooze, TriageButtons } from "./TriageButtons"
import type { TriageAction } from "./useAttentionItems"
import { useDecisionOptions } from "./useDecisionOptions"

interface DecisionProps {
  item: MachineItem
  title: string
  detail: string
  position: number
  total: number
  open: () => void
  act: (change: TriageAction) => Promise<void>
  advance: (answered: boolean) => void
}

/** One item from Action needed. Keyboard and mouse choices share the same action. */
export function Decision(props: DecisionProps) {
  const agent = useDecisionOptions(props.item)
  return <Choices key={agent.prompt?.menu.id ?? "actions"} {...props} agent={agent} />
}

/** Reset the selected answer and any draft whenever the agent changes its question. */
function Choices({
  item,
  title,
  detail,
  position,
  total,
  open,
  act,
  advance,
  agent,
}: DecisionProps & { agent: ReturnType<typeof useDecisionOptions> }) {
  const t = useTranslate()
  const card = useRef<HTMLDivElement>(null)
  const choices = useRef<HTMLDivElement>(null)
  const [selected, setSelected] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const problem = error ?? agent.error
  const [draft, setDraft] = useState<string | null>(null)
  const { prompt, options, choose, loading } = agent
  const labels = loading
    ? []
    : options.length
      ? options
      : [t("Open"), t("Dismiss"), t("Snooze until tomorrow"), t("Snooze for a week")]
  useEffect(() => {
    if (!document.activeElement?.matches("input,textarea,select,[contenteditable=true]"))
      card.current?.focus()
  }, [])
  useEffect(() => {
    const next = () => {
      if (!busy) {
        card.current?.focus()
        advance(false)
      }
    }
    window.addEventListener("next-decision", next)
    return () => window.removeEventListener("next-decision", next)
  }, [advance, busy])

  const reportError = (cause: Error) => {
    setError(cause.message)
    setBusy(false)
    card.current?.focus()
  }
  const triage = (change: TriageAction) => {
    if (busy) return
    setError(null)
    setBusy(true)
    act(change)
      .then(() => {
        setBusy(false)
        advance(false)
      })
      .catch(reportError)
  }
  const answer = async (index: number) => {
    if (busy || !labels[index]) return
    setSelected(index)
    setError(null)
    if (
      options.length &&
      prompt?.menu.options[index]?.freeText &&
      (selected !== index || draft === null)
    ) {
      setDraft("")
      return
    }
    if (!options.length) {
      if (index === 0) open()
      else triage(index === 1 ? { action: "dismiss" } : snooze(index === 2 ? 1 : 7))
      return
    }
    setBusy(true)
    if (await choose(index, draft ?? undefined)) advance(true)
    else {
      setDraft(null)
      setBusy(false)
      card.current?.focus()
    }
  }
  const submit = (index: number) => {
    answer(index).catch(reportError)
  }
  const onKeyDown = (event: KeyboardEvent) => {
    if (
      event.defaultPrevented ||
      event.metaKey ||
      event.ctrlKey ||
      event.altKey ||
      event.shiftKey ||
      event.nativeEvent.isComposing
    )
      return
    const key = event.key
    if (key === "Enter" && event.target instanceof HTMLButtonElement) return
    if (draft !== null) {
      if (key === "Escape") {
        setDraft(null)
        card.current?.focus()
      } else if (key === "Enter" && !event.repeat) submit(selected)
      else return
    } else if (key === "e" && !event.repeat) triage({ action: "dismiss" })
    else if (key === "s" && !event.repeat) triage(snooze(1))
    else if (!labels.length || busy) return
    else if (key.startsWith("Arrow")) {
      const step = key === "ArrowDown" || key === "ArrowRight" ? 1 : -1
      const next = (selected + step + labels.length) % labels.length
      setSelected(next)
      choices.current?.children[next]?.scrollIntoView?.({ block: "nearest" })
      card.current?.focus({ preventScroll: true })
    } else if (!event.repeat && key === "Enter") submit(selected)
    else if (!event.repeat && /^[1-9]$/.test(key)) submit(Number(key) - 1)
    else return
    event.preventDefault()
  }
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: focused decision handles number and arrow shortcuts
    <div
      data-testid="decision"
      ref={card}
      tabIndex={-1}
      onKeyDown={onKeyDown}
      className="mx-auto flex max-w-2xl flex-col gap-4 px-6 py-10 outline-none"
    >
      <div className="flex justify-between text-muted-foreground text-xs">
        <span>
          {item.projectName}
          {item.machineName && ` · ${item.machineName}`}
        </span>
        <span>
          {position} / {total}
        </span>
      </div>
      <div>
        <p className="text-muted-foreground text-sm">{prompt ? title : detail}</p>
        <h2 className="break-words font-semibold text-xl">{prompt?.title ?? title}</h2>
      </div>
      {prompt?.detail && (
        <pre className="max-h-64 overflow-y-auto whitespace-pre-wrap break-words rounded-md bg-muted p-3 text-xs">
          {prompt.detail}
        </pre>
      )}
      {loading && <p>{t("Loading…")}</p>}
      {problem && <WindowNotice role="alert" testId="decision-error" message={problem} />}
      <div ref={choices} className="flex flex-col gap-2">
        {labels.map((label, index) => {
          const option = prompt?.menu.options[index]
          return (
            <button
              key={option?.key ?? label}
              type="button"
              disabled={busy}
              aria-pressed={option?.checked ?? undefined}
              className={cn(
                "flex items-center gap-3 rounded-md border p-3 text-left text-sm hover:bg-muted disabled:opacity-60",
                selected === index ? "border-primary bg-muted" : "border-border",
              )}
              onClick={() => {
                if (index !== selected) setDraft(null)
                submit(index)
              }}
            >
              <kbd className="rounded border bg-background px-2 py-0.5 text-xs">{index + 1}</kbd>
              <span>
                {option?.checked ? "✓ " : ""}
                {label}
                {option?.detail && (
                  <span className="block text-muted-foreground text-xs">{option.detail}</span>
                )}
              </span>
            </button>
          )
        })}
      </div>
      {prompt && (
        <div className="flex justify-end">
          <TriageButtons disabled={busy} onAction={triage} />
        </div>
      )}
      {draft !== null && (
        <div className="flex gap-2">
          <Input
            autoFocus
            value={draft}
            aria-label={t("Answer")}
            onChange={(event) => setDraft(event.target.value)}
          />
          <button type="button" disabled={busy} onClick={() => submit(selected)}>
            {t("Submit")}
          </button>
        </div>
      )}
      <p className="text-muted-foreground text-xs">
        ↑ ↓ {t("Select")} · Enter {t("Confirm")} · {formatBinding(getBinding("next-decision"))}{" "}
        {t("Next decision")} · Shift+Tab {t("Back")}
      </p>
    </div>
  )
}
