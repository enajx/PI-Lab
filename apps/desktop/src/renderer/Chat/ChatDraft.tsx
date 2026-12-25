import { ArrowUp } from "lucide-react"
import { useTextareaDictation } from "../dictation/useTextareaDictation"
import { useTranslate } from "../i18n/language"

interface ChatDraftProps {
  text: string
  setText: (value: string) => void
  disabled: boolean
  busy: boolean
  queue: boolean
  onSubmit: () => void
}

/** The same growing message field for structured and terminal-backed chats. */
export function ChatDraft({ text, setText, disabled, busy, queue, onSubmit }: ChatDraftProps) {
  const t = useTranslate()
  const dictation = useTextareaDictation(setText, !disabled && !busy)
  const label = queue ? t("Queue") : t("Send")
  return (
    <div className="flex min-w-0 items-end gap-2 rounded-3xl border border-border bg-muted/60 py-1.5 ps-4 pe-1.5 transition-colors focus-within:border-foreground/30">
      <textarea
        ref={dictation}
        data-testid="chat-input"
        disabled={disabled}
        readOnly={busy}
        rows={1}
        aria-label={t("Message the agent")}
        placeholder={t("Message the agent")}
        title={t("Message (Enter sends, Shift+Enter adds a line)")}
        className="field-sizing-content max-h-[min(25vh,12rem)] min-w-0 flex-1 resize-none overflow-y-auto bg-transparent py-1 text-foreground text-sm leading-5 outline-none placeholder:text-muted-foreground"
        value={text}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return
          event.preventDefault()
          if (!busy && text.trim()) onSubmit()
        }}
      />
      <button
        type="button"
        aria-label={label}
        title={label}
        className="flex h-7 min-w-7 shrink-0 items-center justify-center gap-1 rounded-full bg-primary px-1.5 text-primary-foreground text-xs transition-colors enabled:hover:bg-primary/85 disabled:bg-foreground/5 disabled:text-muted-foreground"
        onClick={onSubmit}
        disabled={disabled || busy || !text.trim()}
      >
        {queue && <span className="ps-1">{label}</span>}
        <ArrowUp aria-hidden className="size-4" />
      </button>
    </div>
  )
}
