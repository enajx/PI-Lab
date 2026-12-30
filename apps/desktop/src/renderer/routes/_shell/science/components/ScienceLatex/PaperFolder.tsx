import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { ChevronDown, FolderOpen, X } from "lucide-react"
import { type ReactNode, useRef, useState } from "react"
import { usePopupDismiss } from "../../../../../components/usePopupDismiss"
import { useTranslate } from "../../../../../i18n/language"
import { WindowNotice } from "../../../../../notifications/WindowNotice"
import { useTRPC } from "../../../../../trpc/react"
import { PaperDialog } from "./PaperSyncBar"

/** Whether Sync is on for a project folder that is not an Overleaf clone (see `paper.link`). */
export type RootChoice = "sync" | "no-sync"

/** A folder the user chose as the paper folder, after the folder checks. */
export interface ChosenPaperFolder {
  dir: string
  /** The user's answer in the project-folder pop-up, or null when it was not asked. */
  rootChoice: RootChoice | null
  /** The folder as shown to the user (from `paper.checkFolder`). */
  displayDir: string
}

/** A project folder that is not an Overleaf clone, waiting for the user's choice. */
interface RootPrompt {
  dir: string
  displayDir: string
  /** Its `origin` URL without credentials, or null when it has no remote. */
  remoteUrl: string | null
}

/** A folder found inside a chosen folder that can be a paper folder (from `paper.checkFolder`). */
interface PaperCandidate {
  dir: string
  /** Path relative to the chosen folder. */
  relPath: string
  /** True when it is an Overleaf clone. */
  overleaf: boolean
}

/** A chosen folder that cannot be a paper folder, with the papers found inside it. */
interface NotPaperPrompt {
  inside: PaperCandidate[]
  /** True when the search inside it stopped early, so papers may be missing. */
  stoppedEarly: boolean
}

/** The label for a paper folder's `displayDir`: "Project folder" for ".", else the path itself. */
export function paperFolderLabel(displayDir: string, t: (english: string) => string): string {
  return displayDir === "." ? t("Project folder") : displayDir
}

/** The part of a `paper.detect` result that says which folder to use by itself. */
interface PaperSearchResult {
  clones: { dir: string; relPath: string }[]
  /** Absent in an older server's answer. */
  folder?: { dir: string; relPath: string } | null
}

/**
 * The folder to use as the paper folder without asking: the only Overleaf clone,
 * else the folder found by its name; null when there is none.
 */
export function detectedPaperFolder(
  search: PaperSearchResult,
): { dir: string; relPath: string } | null {
  return (search.clones.length === 1 ? search.clones[0] : search.folder) ?? null
}

/**
 * The folder picker with the paper folder checks, shared by the setup page,
 * the editor footer and the Edit project dialog. `choose` asks for a folder
 * and checks it (`paper.checkFolder`). A folder that cannot be a paper (no
 * .tex file at its top level and not an Overleaf clone) is never used: a
 * dialog lists the papers found inside it to choose one (checked the same
 * way), or says none were found. The project folder, when it is not an
 * Overleaf clone, first shows the pop-up with its three options; "Choose
 * another folder" opens the picker again. The caller renders `dialog`.
 * The chosen folder goes to `onChosen`, and errors go to `onError`.
 */
export function usePaperFolderPicker(
  projectId: string,
  onChosen: (chosen: ChosenPaperFolder) => void,
  onError: (cause: { message: string }) => void,
): { choose: () => void; busy: boolean; dialog: ReactNode } {
  const trpc = useTRPC()
  const queryClient = useQueryClient()
  const [rootPrompt, setRootPrompt] = useState<RootPrompt | null>(null)
  const [notPaperPrompt, setNotPaperPrompt] = useState<NotPaperPrompt | null>(null)
  const [checking, setChecking] = useState(false)
  const pickDirectory = useMutation(trpc.system.pickDirectory.mutationOptions({ onError }))

  /** Check `dir`, then use it, or ask first (not a paper, or the project folder). */
  const checkAndChoose = (dir: string): void => {
    setChecking(true)
    queryClient
      .fetchQuery(trpc.paper.checkFolder.queryOptions({ projectId, dir }))
      .then((check) => {
        if (!check.isPaper) {
          setNotPaperPrompt({ inside: check.inside, stoppedEarly: check.stoppedEarly })
        } else if (check.projectFolder && !check.overleaf) {
          setRootPrompt({ dir, displayDir: check.displayDir, remoteUrl: check.remoteUrl })
        } else onChosen({ dir, rootChoice: null, displayDir: check.displayDir })
      }, onError)
      .finally(() => setChecking(false))
  }

  const choose = (): void => {
    pickDirectory.mutate(undefined, {
      onSuccess: (dir) => {
        if (dir) checkAndChoose(dir)
      },
    })
  }

  const dialog = notPaperPrompt ? (
    <NotPaperDialog
      prompt={notPaperPrompt}
      onChoice={(choice) => {
        setNotPaperPrompt(null)
        if (choice === "other") choose()
        else if (choice !== "cancel") checkAndChoose(choice.dir)
      }}
    />
  ) : rootPrompt ? (
    <RootFolderDialog
      remoteUrl={rootPrompt.remoteUrl}
      onChoice={(choice) => {
        setRootPrompt(null)
        if (choice === "other") choose()
        else if (choice !== "cancel") {
          onChosen({ dir: rootPrompt.dir, rootChoice: choice, displayDir: rootPrompt.displayDir })
        }
      }}
    />
  ) : null
  return { choose, busy: pickDirectory.isPending || checking, dialog }
}

/**
 * Shown when the chosen folder cannot be a paper folder: lists the papers
 * found inside it (Overleaf clones marked) to choose one, or says none were
 * found. "Choose another folder" opens the picker again.
 */
function NotPaperDialog({
  prompt,
  onChoice,
}: {
  prompt: NotPaperPrompt
  onChoice: (choice: PaperCandidate | "other" | "cancel") => void
}) {
  const t = useTranslate()
  const buttonClass = "rounded border border-border px-3 py-1.5 text-sm hover:bg-accent"
  return (
    <PaperDialog
      testId="paper-not-paper-dialog"
      title={t("Not a paper folder")}
      onClose={() => onChoice("cancel")}
    >
      <p className="mt-2 text-muted-foreground text-xs">
        {prompt.inside.length > 0
          ? t("This folder is not a paper folder. Papers found inside it:")
          : t("This folder has no LaTeX files. Choose the paper's own folder.")}
      </p>
      {prompt.inside.length > 0 ? (
        <ul className="mt-2 flex max-h-60 flex-col gap-1 overflow-y-auto">
          {prompt.inside.map((paper) => (
            <li key={paper.dir}>
              <button
                type="button"
                data-testid="paper-inside-option"
                data-rel-path={paper.relPath}
                title={paper.dir}
                data-feature-label={paper.relPath}
                data-feature-help={t("Use this folder as the paper folder.")}
                onClick={() => onChoice(paper)}
                className="flex w-full items-center gap-2 rounded border border-border px-3 py-1.5 text-left font-mono text-xs hover:bg-accent"
              >
                <span className="min-w-0 truncate">{paper.relPath}</span>
                {paper.overleaf ? (
                  <span className="shrink-0 rounded bg-muted px-1.5 font-sans text-[10px] text-muted-foreground">
                    {t("Overleaf")}
                  </span>
                ) : null}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {prompt.stoppedEarly ? (
        <p className="mt-2 text-muted-foreground text-xs">
          {t(
            "This folder has many folders, so the search stopped early. Some papers may be missing.",
          )}
        </p>
      ) : null}
      <div className="mt-4 flex flex-wrap justify-end gap-2">
        <button
          type="button"
          data-testid="paper-not-paper-other"
          className={buttonClass}
          onClick={() => onChoice("other")}
        >
          {t("Choose another folder")}
        </button>
        <button
          type="button"
          data-testid="paper-not-paper-cancel"
          className={buttonClass}
          onClick={() => onChoice("cancel")}
        >
          {t("Cancel")}
        </button>
      </div>
    </PaperDialog>
  )
}

/** What the user chose in {@link RootFolderDialog}. */
type RootDialogChoice = "no-sync" | "sync" | "other" | "cancel"

/**
 * Asked when the chosen folder is the project folder and it is not an Overleaf
 * clone: Sync would commit and push the whole project to its remote. With no
 * remote, "Use it with Sync" is not offered.
 */
function RootFolderDialog({
  remoteUrl,
  onChoice,
}: {
  remoteUrl: string | null
  onChoice: (choice: RootDialogChoice) => void
}) {
  const t = useTranslate()
  const buttonClass = "rounded border border-border px-3 py-1.5 text-sm hover:bg-accent"
  return (
    <PaperDialog
      testId="paper-root-dialog"
      title={t("Use the project folder as the paper folder?")}
      onClose={() => onChoice("cancel")}
    >
      <p className="mt-2 cursor-text select-text text-muted-foreground text-xs">
        {remoteUrl
          ? `${t("This folder is not an Overleaf clone. Sync would commit and push the whole project to:")} ${remoteUrl}`
          : t(
              "This folder is not an Overleaf clone, and it has no Git remote, so Sync cannot run.",
            )}
      </p>
      <div className="mt-4 flex flex-wrap justify-end gap-2">
        <button
          type="button"
          data-testid="paper-root-no-sync"
          className={buttonClass}
          onClick={() => onChoice("no-sync")}
        >
          {t("Use it, edit and build only (no Sync)")}
        </button>
        {remoteUrl ? (
          <button
            type="button"
            data-testid="paper-root-sync"
            className={buttonClass}
            onClick={() => onChoice("sync")}
          >
            {t("Use it with Sync")}
          </button>
        ) : null}
        <button
          type="button"
          data-testid="paper-root-other"
          className={buttonClass}
          onClick={() => onChoice("other")}
        >
          {t("Choose another folder")}
        </button>
      </div>
    </PaperDialog>
  )
}

/**
 * The LaTeX Editor footer's "Paper folder" item: shows the paper folder and
 * opens a small menu to choose another one (same checks as the setup page) or
 * to clear it (forgets the folder, keeps every file; the page then shows the
 * setup).
 */
export function PaperFolderStatusItem({
  projectId,
  dir,
  displayDir,
}: {
  projectId: string
  /** The paper folder's full path, shown as the tooltip. */
  dir: string
  /** The folder as shown to the user (from `paper.get`). */
  displayDir: string
}) {
  const t = useTranslate()
  const trpc = useTRPC()
  const queryClient = useQueryClient()
  const [open, setOpen] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const detected = useQuery(trpc.paper.get.queryOptions({ projectId })).data?.paper?.detected
  const onError = (cause: { message: string }): void => setError(cause.message)
  const changed = (): void => {
    void queryClient.invalidateQueries({ queryKey: trpc.paper.get.queryKey({ projectId }) })
  }
  const link = useMutation(trpc.paper.link.mutationOptions({ onSuccess: changed, onError }))
  const unlink = useMutation(trpc.paper.unlink.mutationOptions({ onSuccess: changed, onError }))
  const picker = usePaperFolderPicker(
    projectId,
    (chosen) => link.mutate({ projectId, dir: chosen.dir, rootChoice: chosen.rootChoice }),
    onError,
  )

  usePopupDismiss(open, [rootRef], () => setOpen(false))

  const busy = picker.busy || link.isPending || unlink.isPending
  const itemClass =
    "flex w-full items-center gap-2 rounded px-2 py-1.5 text-start text-xs hover:bg-accent"
  return (
    <div ref={rootRef} className="relative flex min-w-0 items-center gap-2">
      {error ? <WindowNotice role="alert" message={error} testId="paper-folder-error" /> : null}
      <button
        type="button"
        data-testid="editor-paper-folder"
        title={`${t("Paper folder")}: ${dir}`}
        data-feature-label={t("Paper folder")}
        data-feature-help={`${dir}. ${t("Click to choose or clear the folder that holds the paper.")}`}
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={busy}
        onClick={() => setOpen(!open)}
        className="flex min-w-0 max-w-56 items-center gap-0.5 rounded px-1 transition-colors hover:bg-accent hover:text-foreground disabled:opacity-50"
      >
        {/* Long paths are cut at the start so the folder name stays visible; full path on hover. */}
        <span className="min-w-0 truncate [direction:rtl]">
          <bdi>{paperFolderLabel(displayDir, t)}</bdi>
        </span>
        <ChevronDown className="size-3 shrink-0" aria-hidden />
      </button>
      {open ? (
        <div
          role="menu"
          aria-label={t("Paper folder")}
          className="absolute end-0 bottom-full z-30 mb-1 w-56 rounded-md border border-border bg-popover p-1 text-popover-foreground shadow-lg"
        >
          <div className="px-2 py-1 font-medium text-[10px] text-muted-foreground uppercase tracking-wide">
            {t("Paper folder")}
            {detected ? ` · ${t("Detected")}` : null}
          </div>
          <button
            type="button"
            role="menuitem"
            data-testid="paper-folder-choose"
            onClick={() => {
              setOpen(false)
              setError(null)
              picker.choose()
            }}
            className={itemClass}
          >
            <FolderOpen className="size-3 shrink-0" aria-hidden />
            {t("Choose paper folder…")}
          </button>
          <button
            type="button"
            role="menuitem"
            data-testid="paper-folder-clear"
            title={t("Forget this folder. No files are deleted.")}
            data-feature-label={t("Clear paper folder")}
            onClick={() => {
              setOpen(false)
              setError(null)
              unlink.mutate({ projectId })
            }}
            className={itemClass}
          >
            <X className="size-3 shrink-0" aria-hidden />
            {t("Clear paper folder")}
          </button>
        </div>
      ) : null}
      {picker.dialog}
    </div>
  )
}

/**
 * Shown instead of the editor when the saved paper folder no longer exists
 * (moved, renamed or deleted): says so, and offers to choose the folder again
 * (same checks as the setup page) or to clear it (the page then shows the
 * setup).
 */
export function MissingPaperFolder({ projectId, dir }: { projectId: string; dir: string }) {
  const t = useTranslate()
  const trpc = useTRPC()
  const queryClient = useQueryClient()
  const [error, setError] = useState<string | null>(null)
  const onError = (cause: { message: string }): void => setError(cause.message)
  const changed = (): void => {
    void queryClient.invalidateQueries({ queryKey: trpc.paper.get.queryKey({ projectId }) })
  }
  const link = useMutation(trpc.paper.link.mutationOptions({ onSuccess: changed, onError }))
  const unlink = useMutation(trpc.paper.unlink.mutationOptions({ onSuccess: changed, onError }))
  const picker = usePaperFolderPicker(
    projectId,
    (chosen) => link.mutate({ projectId, dir: chosen.dir, rootChoice: chosen.rootChoice }),
    onError,
  )
  const busy = picker.busy || link.isPending || unlink.isPending
  return (
    <div data-testid="paper-folder-missing" className="flex flex-col gap-3 p-6 text-sm">
      <p role="alert" className="cursor-text select-text">
        {t("The paper folder")} <bdi className="font-mono">{dir}</bdi> {t("was moved or deleted.")}
      </p>
      <div className="flex gap-2">
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            setError(null)
            picker.choose()
          }}
          className="flex items-center gap-1.5 rounded bg-primary px-3 py-1.5 text-primary-foreground text-sm hover:bg-primary/90 disabled:opacity-50"
        >
          <FolderOpen className="size-4" aria-hidden />
          {t("Choose paper folder…")}
        </button>
        <button
          type="button"
          disabled={busy}
          title={t("Forget this folder. No files are deleted.")}
          onClick={() => {
            setError(null)
            unlink.mutate({ projectId })
          }}
          className="flex items-center gap-1.5 rounded border border-border px-3 py-1.5 text-sm hover:bg-accent disabled:opacity-50"
        >
          <X className="size-4" aria-hidden />
          {t("Clear paper folder")}
        </button>
      </div>
      {error ? (
        <WindowNotice role="alert" message={error} testId="missing-paper-folder-error" />
      ) : null}
      {picker.dialog}
    </div>
  )
}
