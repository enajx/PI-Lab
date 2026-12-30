import { ArrowUp, Mic } from "lucide-react"
import { useContext, useState } from "react"
import type { ProjectZoteroFile } from "../../shared/projectZotero"
import { DictationControlsContext } from "../dictation/DictationShortcut"
import { useTextareaDictation } from "../dictation/useTextareaDictation"
import { useTranslate } from "../i18n/language"
import { WindowNotice } from "../notifications/WindowNotice"
import { useProjectZotero, useZoteroPicker } from "./ZoteroPicker"

interface ChatDraftProps {
  projectId?: string
  text: string
  setText: (value: string) => void
  disabled: boolean
  busy: boolean
  delivery?: "queue" | "steer"
  /** The message becomes the agent's goal. */
  goal?: boolean
  onSubmit: (delivery: "queue" | "steer") => void
}

/** The same growing message field for structured and terminal-backed chats. */
export function ChatDraft(props: ChatDraftProps) {
  return props.projectId ? <ProjectDraft {...props} /> : <DraftField {...props} files={[]} />
}

function ProjectDraft(props: ChatDraftProps) {
  const { files, error } = useProjectZotero(props.projectId)
  return (
    <>
      {error && <WindowNotice role="alert" testId="chat-zotero-error" message={error} />}
      <DraftField {...props} files={files} />
    </>
  )
}

function DraftField({
  text,
  setText,
  disabled,
  busy,
  delivery,
  goal,
  onSubmit,
  files,
}: ChatDraftProps & { files: ProjectZoteroFile[] }) {
  const t = useTranslate()
  const controls = useContext(DictationControlsContext)
  const listening = controls?.phase === "listening"
  const micLabel = listening ? t("Stop dictation") : t("Start dictation")
  const [missingTarget, setMissingTarget] = useState(false)
  const dictation = useTextareaDictation(setText, !disabled && !busy)
  const [caret, setCaret] = useState<number | null>(null)
  const mention =
    caret === null || disabled || busy
      ? null
      : (/(?:^|\s)@([^@\n]*)$/.exec(text.slice(0, caret))?.[1] ?? null)
  const close = () => setCaret(null)
  function trackCaret(input: HTMLTextAreaElement): void {
    setCaret(input.selectionStart === input.selectionEnd ? input.selectionStart : null)
  }
  function insert(path: string): void {
    const input = dictation.current
    if (!input || mention === null || caret === null) return
    input.setRangeText(JSON.stringify(path), caret - mention.length - 1, caret, "end")
    setText(input.value)
    close()
  }
  const picker = useZoteroPicker(files, mention, insert, close)
  const label = goal
    ? t("Set goal")
    : delivery === "steer"
      ? t("Steer")
      : delivery
        ? t("Queue")
        : t("Send")
  const placeholder = goal
    ? t("Describe the goal. The agent works until it is met.")
    : t("Message the agent")
  return (
    <div className="relative flex min-w-0 items-end gap-2 rounded-3xl border border-border bg-muted/60 py-1.5 ps-4 pe-1.5 transition-colors focus-within:border-foreground/30">
      {picker.menu}
      <textarea
        aria-controls={picker.listId}
        aria-activedescendant={picker.activeId}
        ref={dictation}
        data-testid="chat-input"
        disabled={disabled}
        readOnly={busy}
        rows={1}
        aria-label={placeholder}
        placeholder={placeholder}
        title={t("Message (Enter sends, Shift+Enter adds a line)")}
        className="field-sizing-content max-h-[min(25vh,12rem)] min-w-0 flex-1 resize-none overflow-y-auto bg-transparent py-1 text-foreground text-sm leading-5 outline-none placeholder:text-muted-foreground"
        value={text}
        onBlur={close}
        onSelect={(event) => trackCaret(event.currentTarget)}
        onChange={(event) => {
          setText(event.target.value)
          trackCaret(event.currentTarget)
        }}
        onKeyDown={(event) => {
          if (event.shiftKey || event.nativeEvent.isComposing) return
          if (!event.altKey && !event.metaKey && !event.ctrlKey && picker.keyDown(event.key)) {
            event.preventDefault()
            event.stopPropagation()
            return
          }
          if (event.key !== "Enter") return
          event.preventDefault()
          if (!busy && text.trim())
            onSubmit(delivery && event.metaKey ? "steer" : (delivery ?? "queue"))
        }}
      />
      {controls && (
        <button
          type="button"
          aria-label={micLabel}
          title={micLabel}
          disabled={
            disabled || busy || controls.selecting || (!listening && controls.phase !== "idle")
          }
          onClick={() => setMissingTarget(!controls.toggle(dictation.current))}
          className="flex size-7 shrink-0 items-center justify-center rounded-full text-muted-foreground enabled:hover:bg-muted enabled:hover:text-foreground disabled:opacity-50"
        >
          <Mic aria-hidden className={listening ? "size-4 text-destructive" : "size-4"} />
        </button>
      )}
      {missingTarget && (
        <WindowNotice
          role="alert"
          testId="chat-dictation-error"
          message={t("Focus a terminal, editor or agent message first.")}
          onDismiss={() => setMissingTarget(false)}
        />
      )}
      <button
        type="button"
        aria-label={label}
        title={label}
        className="flex h-7 min-w-7 shrink-0 items-center justify-center gap-1 rounded-full bg-primary px-1.5 text-primary-foreground text-xs transition-colors enabled:hover:bg-primary/85 disabled:bg-foreground/5 disabled:text-muted-foreground"
        onClick={() => onSubmit(delivery ?? "queue")}
        disabled={disabled || busy || !text.trim()}
      >
        {(delivery || goal) && <span className="ps-1">{label}</span>}
        <ArrowUp aria-hidden className="size-4" />
      </button>
    </div>
  )
}
