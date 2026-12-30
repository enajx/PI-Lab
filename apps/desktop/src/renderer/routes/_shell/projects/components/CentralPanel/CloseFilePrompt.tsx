import { useCallback, useRef, useState } from "react"
import { ConfirmDialog } from "../../../../../components/ConfirmDialog"
import { useTranslate } from "../../../../../i18n/language"
import type { CentralPanelController } from "./useCentralPanel"

interface CloseFilePromptArgs {
  controller: CentralPanelController
  /** Opens the save-location chooser for an untitled buffer. */
  onSaveUntitled: ((relPath: string) => void) | undefined
}

export interface CloseFilePromptState {
  relPath: string
  busy: boolean
  error: string | null
}

/**
 * User close actions for project-view file tabs (tab ×, and Ctrl+W / macOS Cmd+W
 * through CentralPanel): a saved file closes at once, a dirty one opens the
 * unsaved-changes prompt. Closes that the user already confirmed elsewhere
 * (deleting the file) call `controller.closeFile` directly and never prompt.
 */
export function useCloseFilePrompt({ controller, onSaveUntitled }: CloseFilePromptArgs) {
  const { editor, closeFile } = controller
  const [prompt, setPrompt] = useState<CloseFilePromptState | null>(null)
  const latest = useRef({ tabs: editor.tabs, closeFile, prompt })
  latest.current = { tabs: editor.tabs, closeFile, prompt }

  /** Close one file tab, asking first when it has unsaved changes. */
  const requestClose = useCallback((relPath: string): void => {
    const current = latest.current
    // The prompt is already asking about a file: another close request waits for it.
    if (current.prompt) return
    if (current.tabs.find((tab) => tab.relPath === relPath)?.dirty) {
      setPrompt({ relPath, busy: false, error: null })
    } else {
      current.closeFile(relPath)
    }
  }, [])

  const choose = async (choice: "save" | "discard" | "cancel"): Promise<void> => {
    if (!prompt || prompt.busy) return
    const { relPath } = prompt
    if (choice === "cancel") {
      setPrompt(null)
      return
    }
    if (choice === "discard") {
      setPrompt(null)
      closeFile(relPath)
      return
    }
    if (editor.buffers.find((buffer) => buffer.relPath === relPath)?.untitled) {
      if (!onSaveUntitled) {
        setPrompt({ relPath, busy: false, error: `Could not save ${relPath}: no save location.` })
        return
      }
      // The untitled file stays open while its save location is chosen.
      setPrompt(null)
      onSaveUntitled(relPath)
      return
    }
    setPrompt({ relPath, busy: true, error: null })
    const result = await editor.saveFile(relPath).then(
      (saved) => (saved ? null : `Could not save ${relPath}. The file stays open.`),
      (cause: unknown) =>
        `Could not save ${relPath}: ${cause instanceof Error ? cause.message : String(cause)}`,
    )
    if (result !== null) {
      setPrompt({ relPath, busy: false, error: result })
      return
    }
    // Edits typed while saving are not on disk yet: keep the file and ask again.
    const after = editor.bufferAccess.read().find((buffer) => buffer.relPath === relPath)
    if (after && after.content !== after.savedContent) {
      setPrompt({ relPath, busy: false, error: `${relPath} changed while saving.` })
      return
    }
    setPrompt(null)
    closeFile(relPath)
  }

  return { prompt, choose, requestClose }
}

/** Save / Discard / Cancel prompt for closing one dirty file tab. */
export function CloseFilePrompt({
  prompt,
  onChoose,
}: {
  prompt: CloseFilePromptState
  onChoose: (choice: "save" | "discard" | "cancel") => void
}) {
  const t = useTranslate()
  return (
    <ConfirmDialog
      testId="close-file-prompt"
      title={t("Unsaved changes")}
      body={t("Save changes to {name} before closing?")}
      name={prompt.relPath}
      confirmLabel={prompt.busy ? t("Saving…") : t("Save")}
      others={[{ label: t("Discard"), onChoose: () => onChoose("discard") }]}
      pending={prompt.busy}
      onCancel={() => onChoose("cancel")}
      onConfirm={() => onChoose("save")}
    />
  )
}
