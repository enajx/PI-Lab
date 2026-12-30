import { DEFAULT_EDITOR_SETTINGS } from "@pi-lab/local-db/editor-settings"
import { Input } from "@pi-lab/ui"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { type ReactNode, useRef, useState } from "react"
import { ConfirmDialog } from "../../../../../components/ConfirmDialog"
import { useTranslate } from "../../../../../i18n/language"
import { useDisplayPath } from "../../../../../trpc/displayPath"
import { useTRPC, useTRPCClient } from "../../../../../trpc/react"
import { DialogError } from "./PaperSyncBar"

const buttonClass = "rounded border border-border px-2.5 py-1 text-xs hover:bg-accent"

/** The parent folder of a `/`-separated path (display form or absolute). */
export function parentOf(path: string): string {
  const trimmed = path.replace(/\/+$/, "")
  const cut = trimmed.lastIndexOf("/")
  return cut <= 0 ? trimmed : trimmed.slice(0, cut)
}

interface Question {
  dir: string
  answer: (dir: string | null) => void
}

/**
 * Where a paper added with no project goes (Add Overleaf project and Start
 * draft). `ask(url)` gets the proposed folder, `<papers folder>/<name>` from
 * `paper.standaloneTarget`. With "Ask where to put new papers" on in Settings
 * it shows a dialog with that folder (shown with `~`), which the user can type
 * over or choose with Change…, and "Always put new papers in <folder>" to stop
 * asking (that saves the parent folder as the papers folder). Resolves to the
 * folder, or null when the user cancels. The caller renders `dialog`.
 */
export function usePaperDestination(): {
  ask: (url: string | null) => Promise<string | null>
  dialog: ReactNode
} {
  const t = useTranslate()
  const trpc = useTRPC()
  const client = useTRPCClient()
  const queryClient = useQueryClient()
  const display = useDisplayPath()
  const settings = useQuery(trpc.settings.get.queryOptions())
  const askFirst = (settings.data?.editor ?? DEFAULT_EDITOR_SETTINGS).askPapersFolder
  const [question, setQuestion] = useState<Question | null>(null)

  const ask = async (url: string | null): Promise<string | null> => {
    const { dir } = await client.paper.standaloneTarget.query({ url })
    if (!askFirst) return dir
    return new Promise((answer) => setQuestion({ dir: display(dir), answer }))
  }

  const dialog = question ? (
    <DestinationDialog
      initial={question.dir}
      onAnswer={async (dir, remember) => {
        if (dir !== null && remember) {
          await client.settings.updateEditor.mutate({
            papersFolder: parentOf(dir),
            askPapersFolder: false,
          })
          void queryClient.invalidateQueries({ queryKey: trpc.settings.get.queryKey() })
        }
        setQuestion(null)
        question.answer(dir)
      }}
      pickFolder={() => client.system.pickDirectory.mutate()}
      display={display}
      t={t}
    />
  ) : null
  return { ask, dialog }
}

function DestinationDialog({
  initial,
  onAnswer,
  pickFolder,
  display,
  t,
}: {
  initial: string
  onAnswer: (dir: string | null, remember: boolean) => Promise<void>
  pickFolder: () => Promise<string | null>
  display: (path: string) => string
  t: (english: string) => string
}) {
  const field = useRef<HTMLInputElement>(null)
  const [dir, setDir] = useState(initial)
  const [remember, setRemember] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const chosen = dir.trim()
  return (
    <ConfirmDialog
      testId="paper-destination-dialog"
      title={t("Where should the paper go?")}
      body={t("PI Lab makes this folder for the paper. It must be new or empty.")}
      confirmLabel={t("Continue")}
      confirmTestId="paper-destination-ok"
      confirmDisabled={chosen === ""}
      cancelTestId="paper-destination-cancel"
      wide
      pending={false}
      field={field}
      onCancel={() => void onAnswer(null, false)}
      onConfirm={() => {
        setError(null)
        onAnswer(chosen, remember).then(undefined, (cause: Error) => setError(cause.message))
      }}
    >
      <div className="flex items-center gap-2">
        <Input
          ref={field}
          data-testid="paper-destination-dir"
          aria-label={t("Paper folder")}
          className="h-7 font-mono text-xs"
          value={dir}
          onChange={(event) => setDir(event.target.value)}
        />
        <button
          type="button"
          data-testid="paper-destination-change"
          className={`${buttonClass} shrink-0`}
          onClick={() => {
            setError(null)
            pickFolder().then(
              (picked) => {
                if (picked) setDir(display(picked))
              },
              (cause: Error) => setError(cause.message),
            )
          }}
        >
          {t("Change…")}
        </button>
      </div>
      <label className="flex items-center gap-2 text-muted-foreground text-xs">
        <input
          type="checkbox"
          data-testid="paper-destination-remember"
          checked={remember}
          onChange={(event) => setRemember(event.target.checked)}
        />
        {t("Always put new papers in")} <span className="font-mono">{parentOf(chosen)}</span>
        {t(", don't ask again")}
      </label>
      <DialogError error={error} />
    </ConfirmDialog>
  )
}
