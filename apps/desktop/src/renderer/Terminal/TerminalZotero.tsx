import type { Terminal } from "@xterm/xterm"
import {
  type Ref,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react"
import { useProjectZotero, useZoteroPicker } from "../Chat/ZoteroPicker"
import { WindowNotice } from "../notifications/WindowNotice"
import { quoteShellPath } from "./terminalKeyMapping"

type ActiveBuffer = Terminal["buffer"]["active"]
type ForwardInput = (data: string) => void
export interface TerminalPicker {
  onInput: (data: string) => void
  keyDown: (event: KeyboardEvent, buffer: ActiveBuffer, send: ForwardInput) => boolean
  release: () => void
}

/** Keep the query in the picker until a selection replaces it or Escape gives it to the CLI. */
export function TerminalZotero({
  projectId,
  ref,
  visible,
}: {
  projectId: string
  ref: Ref<TerminalPicker>
  visible: boolean
}) {
  const { files: links, error } = useProjectZotero(projectId)
  // A terminal treats control characters as keys even inside shell quotes.
  const files = useMemo(() => links.filter(({ path }) => !/\p{Cc}/u.test(path)), [links])
  const [pending, setPending] = useState<{ query: string; send: ForwardInput } | null>(null)
  const release = useCallback(() => {
    if (!pending) return
    pending.send(`@${pending.query}`)
    setPending(null)
  }, [pending])
  useEffect(() => {
    if (files.length === 0) release()
  }, [files.length, release])
  const picker = useZoteroPicker(
    files,
    pending?.query ?? null,
    (path) => {
      pending?.send(quoteShellPath(path))
      setPending(null)
    },
    release,
  )
  // Input can be ahead of the rendered cursor, especially on a remote machine.
  // A fresh agent may display its prompt or a separator before the cursor.
  const atBoundary = useRef<boolean | null>(true)
  function startsToken(buffer: ActiveBuffer): boolean {
    if (atBoundary.current !== null) return atBoundary.current
    const previous =
      buffer.cursorX > 0 &&
      buffer
        .getLine(buffer.baseY + buffer.cursorY)
        ?.getCell(buffer.cursorX - 1)
        ?.getChars()
    return !previous || /\s/u.test(previous)
  }

  useImperativeHandle(
    ref,
    (): TerminalPicker => ({
      onInput(data) {
        // Cursor moves and deletes depend on the visible line. Ignore automatic
        // terminal replies (focus, cursor position) sent through the same channel.
        if (data === "\x7f" || (data.startsWith("\x1b") && /[A-DHF~]$/u.test(data)))
          atBoundary.current = null
        else if (!data.startsWith("\x1b"))
          atBoundary.current = /\s$/u.test(data) || data === "\x03" || data === "\x15"
      },
      release,
      keyDown(event, buffer, send) {
        const { key } = event
        if (files.length === 0 || ["Shift", "Control", "Meta", "Alt", "AltGraph"].includes(key))
          return false
        if (
          event.isComposing ||
          event.metaKey ||
          (event.ctrlKey && !event.getModifierState("AltGraph")) ||
          (event.altKey && key !== "@") ||
          (event.shiftKey && key.length !== 1)
        ) {
          release()
          return false
        }
        if (!pending) {
          if (key !== "@" || !startsToken(buffer)) return false
          setPending({ query: "", send })
          return true
        }
        if (picker.keyDown(key)) return true
        if (key === "Backspace") {
          setPending(pending.query ? { query: pending.query.slice(0, -1), send } : null)
          return true
        }
        if (key.length === 1) {
          setPending({ query: pending.query + key, send })
          return true
        }
        // Give the CLI the pending text before it handles any other command.
        release()
        return key === "Tab"
      },
    }),
  )
  return (
    <>
      {visible && error && <WindowNotice role="alert" message={error} />}
      {picker.menu && <div className="absolute inset-x-2 bottom-12">{picker.menu}</div>}
    </>
  )
}
