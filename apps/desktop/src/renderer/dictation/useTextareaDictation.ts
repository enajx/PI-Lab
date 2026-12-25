import { type RefObject, useLayoutEffect, useRef } from "react"
import { registerDictationTarget } from "./targets"

/** Let the agent composer receive text at its selection without submitting the draft. */
export function useTextareaDictation(
  setText: (text: string) => void,
  enabled: boolean,
): RefObject<HTMLTextAreaElement | null> {
  const textarea = useRef<HTMLTextAreaElement>(null)
  const selection = useRef<number | null>(null)
  useLayoutEffect(() => {
    const input = textarea.current
    if (!input || !enabled) return
    return registerDictationTarget({
      kind: "composer",
      element: input,
      insert: (text) => {
        const { value, selectionStart, selectionEnd } = input
        selection.current = selectionStart + text.length
        setText(value.slice(0, selectionStart) + text + value.slice(selectionEnd))
      },
      focus: () => input.focus(),
    })
  }, [enabled, setText])
  useLayoutEffect(() => {
    if (selection.current === null) return
    textarea.current?.setSelectionRange(selection.current, selection.current)
    selection.current = null
  })
  return textarea
}
