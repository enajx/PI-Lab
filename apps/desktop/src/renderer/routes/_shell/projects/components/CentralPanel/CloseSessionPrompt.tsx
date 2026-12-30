import { useCallback, useRef, useState } from "react"
import { ConfirmDialog } from "../../../../../components/ConfirmDialog"
import { useTranslate } from "../../../../../i18n/language"

/** An agent, terminal or notebook tab (or the Run tab) that a close request would stop. */
export interface CloseSessionTarget {
  kind: "agent" | "terminal" | "notebook"
  label: string
  /** Close the tab and stop its process (the same close the tab × runs). */
  close: () => void
}

/**
 * Cmd+W and Ctrl+W on an agent or terminal tab, and any close of a notebook tab:
 * closing it stops the process (a notebook's server, with its unsaved edits), so
 * the prompt asks first. One prompt at a time; requests while it is open wait.
 */
export function useCloseSessionPrompt() {
  const [prompt, setPrompt] = useState<CloseSessionTarget | null>(null)
  const latest = useRef(prompt)
  latest.current = prompt

  /** Ask before closing `target`; ignored while a prompt is already open. */
  const requestClose = useCallback((target: CloseSessionTarget): void => {
    if (latest.current) return
    latest.current = target
    setPrompt(target)
  }, [])

  const choose = (choice: "close" | "cancel"): void => {
    const target = latest.current
    if (!target) return
    latest.current = null
    setPrompt(null)
    if (choice === "close") target.close()
  }

  return { prompt, requestClose, choose }
}

const PROMPT_TEXT = {
  agent: { title: "Stop agent?", body: "Closing this tab stops {name}.", close: "Stop agent" },
  terminal: {
    title: "Close terminal?",
    body: "Closing this tab stops {name} and anything running in it.",
    close: "Close terminal",
  },
  notebook: {
    title: "Close notebook?",
    body: "Save {name} in its tab first. Closing stops its server.",
    close: "Close",
  },
} as const

/** Cancel / Stop agent (Close terminal, Close notebook) prompt for closing one tab. */
export function CloseSessionPrompt({
  prompt,
  onChoose,
}: {
  prompt: CloseSessionTarget
  onChoose: (choice: "close" | "cancel") => void
}) {
  const t = useTranslate()
  const text = PROMPT_TEXT[prompt.kind]
  return (
    <ConfirmDialog
      testId="close-session-prompt"
      title={t(text.title)}
      body={t(text.body)}
      name={prompt.label}
      confirmLabel={t(text.close)}
      confirmTestId="close-session-confirm"
      destructive
      pending={false}
      onCancel={() => onChoose("cancel")}
      onConfirm={() => onChoose("close")}
    />
  )
}
