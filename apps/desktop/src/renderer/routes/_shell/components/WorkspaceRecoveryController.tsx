import { DEFAULT_EDITOR_SETTINGS } from "@pi-lab/local-db/editor-settings"
import { useQuery } from "@tanstack/react-query"
import { useEffect, useRef, useState, useSyncExternalStore } from "react"
import type { AppIconBridge } from "../../../../shared/appIcon"
import type { BackgroundTrayBridge } from "../../../../shared/backgroundTray"
import type { CloseTabBridge } from "../../../../shared/closeTab"
import type { DesktopErrorBridge } from "../../../../shared/desktopError"
import type { QuickEditBridge } from "../../../../shared/quickEdit"
import type { ShutdownBridge, ShutdownRequest } from "../../../../shared/shutdown"
import type { UpdatesBridge } from "../../../../shared/updates"
import { ConfirmDialog } from "../../../components/ConfirmDialog"
import {
  drainFileOperations,
  SHUTDOWN_DRAIN_MS,
} from "../../../Editor/hooks/useEditorBuffers/fileOperations"
import { useTranslate } from "../../../i18n/language"
import { WindowNotice } from "../../../notifications/WindowNotice"
import { readRestoreProjectTabs, useRestoreProjectTabs } from "../../../preferences/preferences"
import {
  discardQuickDrafts,
  markQuickBufferSaved,
  readDirtyQuickBuffers,
  readUntitledDraft,
  writeUntitledDraft,
} from "../../../QuickEditor/quickEditorState"
import { useTRPC, useTRPCClient } from "../../../trpc/react"
import { closeDiscardedBuffers, saveProjectBuffer } from "../projects/-workspaceEditorOperations"
import { type AffectedBuffer, isDirtyBuffer } from "../projects/-workspaceRecovery"
import { workspaceRecovery } from "../projects/-workspaceState"
import { useNewFileController } from "./NewFileController"

declare global {
  interface Window {
    piLab?: {
      platform: string
      shutdown: ShutdownBridge
      closeTab?: CloseTabBridge
      desktopErrors?: DesktopErrorBridge
      getPathForFile?: (file: File) => string
      getZoomFactor?: () => number
      setInterfaceLanguage?: (language: string) => void
      quickEdit?: QuickEditBridge
      backgroundTray?: BackgroundTrayBridge
      updates?: UpdatesBridge
      appIcon?: AppIconBridge
    }
  }
}

/** Own recovery warnings and native close decisions above project-route teardown. */
export function WorkspaceRecoveryController() {
  const t = useTranslate()
  const store = workspaceRecovery()
  const trpc = useTRPC()
  const client = useTRPCClient()
  const settings =
    useQuery(trpc.settings.get.queryOptions()).data?.editor ?? DEFAULT_EDITOR_SETTINGS
  const settingsRef = useRef(settings)
  settingsRef.current = settings
  const { chooseNewFile } = useNewFileController()
  const [recoveryEnabled] = useRestoreProjectTabs()
  useSyncExternalStore(store.subscribeRecovery, store.getRevision, store.getRevision)
  const [, setSummaryRevision] = useState(0)
  useEffect(() => store.subscribe(() => setSummaryRevision((value) => value + 1)), [store])
  const [request, setRequest] = useState<ShutdownRequest | null>(null)
  const pending = useRef<ShutdownRequest | null>(null)
  const [affected, setAffected] = useState<AffectedBuffer[]>([])
  const [error, setError] = useState<string | null>(null)
  const [untitledLocationRequested, setUntitledLocationRequested] = useState(false)
  const [busy, setBusy] = useState(false)
  const busyRef = useRef(false)

  useEffect(() => {
    const bridge = window.piLab?.shutdown
    if (!bridge) return
    return bridge.subscribe((next) => {
      if (window.location.hash.startsWith("#/quick-edit")) return
      if (pending.current?.requestId === next.requestId) {
        pending.current = next
        setRequest((current) => (current ? next : null))
        return
      }
      if (pending.current) return
      pending.current = next
      // Main already canceled the native event. Wait for in-flight writes and
      // formatter reads before deciding whether the current revision is protected.
      void drainFileOperations(SHUTDOWN_DRAIN_MS).then(() => {
        if (pending.current?.requestId !== next.requestId) return
        store.flush()
        const unprotected = store.affected(readRestoreProjectTabs())
        if (
          unprotected.length === 0 &&
          readDirtyQuickBuffers().length === 0 &&
          !readUntitledDraft()
        ) {
          bridge.respond({ requestId: next.requestId, allow: true })
          pending.current = null
          setRequest(null)
          return
        }
        setRequest(pending.current)
        setAffected(unprotected)
        setError(null)
      })
    })
  }, [store])

  const respond = (allow: boolean): void => {
    const current = pending.current
    if (!current) return
    window.piLab?.shutdown.respond({ requestId: current.requestId, allow })
    pending.current = null
    setRequest(null)
    setAffected([])
    setError(null)
    setUntitledLocationRequested(false)
  }

  const currentAffected = (): AffectedBuffer[] => {
    const current = store.affected(readRestoreProjectTabs())
    // A failed explicit save remains an affected item until resolved or discarded,
    // even if its draft becomes recoverable while the dialog stays open.
    for (const previous of affected) {
      const buffer = store
        .read(previous.projectId, true)
        ?.buffers.find((entry) => entry.relPath === previous.buffer.relPath)
      if (
        buffer &&
        isDirtyBuffer(buffer) &&
        !current.some(
          (item) => item.projectId === previous.projectId && item.buffer.relPath === buffer.relPath,
        )
      )
        current.push({ projectId: previous.projectId, buffer })
    }
    return current
  }

  const save = async (): Promise<void> => {
    if (busyRef.current) return
    busyRef.current = true
    setBusy(true)
    setError(null)
    try {
      const latest = currentAffected()
      for (const item of latest) {
        const result = await saveProjectBuffer(
          store,
          client,
          item.projectId,
          item.buffer.relPath,
          settingsRef.current,
          chooseNewFile,
        )
        if (!result.saved) {
          setError(result.error ?? t("Could not save all affected files. PI Lab is still open."))
          setAffected(currentAffected())
          return
        }
      }
      const quickEdit = window.piLab?.quickEdit
      for (const buffer of readDirtyQuickBuffers()) {
        if (!quickEdit) {
          setError("The quick editor is unavailable. PI Lab is still open.")
          return
        }
        const result = await quickEdit
          .save(buffer.target.id, buffer.content, buffer.baseline, false)
          .then(
            (saved) => saved,
            (cause: unknown) => {
              setError(`Could not save ${buffer.target.path}: ${String(cause)}`)
              return null
            },
          )
        if (!result) return
        if (result.status === "conflict") {
          setError(`${buffer.target.path} changed on disk. PI Lab is still open.`)
          return
        }
        markQuickBufferSaved(buffer.target.id, buffer.content, result.baseline)
      }
      if (readUntitledDraft()) {
        setUntitledLocationRequested(true)
        return
      }
      await drainFileOperations(SHUTDOWN_DRAIN_MS)
      store.flush()
      const remaining = store.affected(readRestoreProjectTabs())
      if (remaining.length > 0 || readDirtyQuickBuffers().length > 0 || readUntitledDraft()) {
        setAffected(remaining)
        setError(t("There are newer unsaved edits. PI Lab is still open."))
        return
      }
      respond(true)
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }

  const discard = async (): Promise<void> => {
    if (busyRef.current) return
    busyRef.current = true
    setBusy(true)
    setError(null)
    try {
      await drainFileOperations(SHUTDOWN_DRAIN_MS)
      const latest = currentAffected()
      if (!store.discard(latest, closeDiscardedBuffers)) {
        setError(
          t("Could not remove the discarded drafts from recovery storage. PI Lab is still open."),
        )
        setAffected(currentAffected())
        return
      }
      await drainFileOperations(SHUTDOWN_DRAIN_MS)
      store.flush()
      const remaining = store.affected(readRestoreProjectTabs())
      if (remaining.length > 0) {
        setAffected(remaining)
        setError(t("There are newer unsaved edits. PI Lab is still open."))
        return
      }
      discardQuickDrafts()
      respond(true)
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }

  /** Save a hidden Untitled draft to the location selected in the recovery dialog. */
  const saveUntitled = async (choice: "project" | "anywhere"): Promise<void> => {
    if (busyRef.current) return
    busyRef.current = true
    setBusy(true)
    setError(null)
    const content = readUntitledDraft()
    let saved = false
    if (choice === "project") {
      const destination = await chooseNewFile("").then(
        (value) => value,
        (cause: unknown) => {
          setError(`Could not choose a project file: ${String(cause)}`)
          return null
        },
      )
      if (destination) {
        const result = await client.workspaces.ensureMain
          .mutate({ projectId: destination.projectId })
          .then(
            (workspace) =>
              client.files.write.mutate({
                workspaceId: workspace.id,
                relPath: destination.relPath,
                content,
                // A new file chosen in the New file dialog: no opened version to check.
                expected: null,
              }),
            (cause: unknown) => {
              setError(`Could not save Untitled: ${String(cause)}`)
              return null
            },
          )
          .then(
            (written) => written,
            (cause: unknown) => {
              setError(`Could not save Untitled: ${String(cause)}`)
              return null
            },
          )
        saved = result?.status === "saved" && result.matchesWrittenContent
        if (result && !saved)
          setError("Saved file differs from Untitled content. PI Lab is still open.")
      }
    } else {
      const quickEdit = window.piLab?.quickEdit
      if (!quickEdit) setError("The quick editor is unavailable. PI Lab is still open.")
      const result = await quickEdit?.saveUntitled(content).then(
        (value) => value,
        (cause: unknown) => {
          setError(`Could not save Untitled: ${String(cause)}`)
          return null
        },
      )
      saved = Boolean(result)
    }
    busyRef.current = false
    setBusy(false)
    setUntitledLocationRequested(false)
    if (!saved) return
    if (readUntitledDraft() !== content) {
      setError("There are newer unsaved edits. PI Lab is still open.")
      return
    }
    writeUntitledDraft("")
    if (store.affected(readRestoreProjectTabs()).length > 0 || readDirtyQuickBuffers().length > 0) {
      setError("There are newer unsaved edits. PI Lab is still open.")
      return
    }
    respond(true)
  }

  const warnings = store.warnings()
  const hasRecoveryIssue = warnings.length > 0
  if (!recoveryEnabled && store.affected(false).length > 0)
    warnings.push(
      t("Draft recovery is disabled. Current unsaved edits are not protected across relaunch."),
    )
  return (
    <>
      {warnings.length > 0 ? (
        <WindowNotice
          testId="recovery-warning"
          role={hasRecoveryIssue ? "alert" : "status"}
          message={warnings.map((message) => t(message)).join("\n")}
        />
      ) : null}
      {request ? (
        <ConfirmDialog
          testId="unsaved-changes-dialog"
          title={t("Unsaved changes")}
          body={`${t("These edits are not protected by draft recovery. Save or discard them before")} ${
            request.intent === "quit" ? t("quitting") : t("closing the window")
          }.`}
          confirmLabel={busy ? t("Saving…") : t("Save affected")}
          others={[{ label: t("Discard affected"), onChoose: () => void discard() }]}
          pending={busy}
          onCancel={() => respond(false)}
          onConfirm={() => void save()}
        >
          <ul className="max-h-40 overflow-auto [overflow-wrap:anywhere]">
            {affected.map((item) => (
              <li key={`${item.projectId}:${item.buffer.relPath}`}>{item.buffer.relPath}</li>
            ))}
            {readDirtyQuickBuffers().map((buffer) => (
              <li key={buffer.target.id}>{buffer.target.path}</li>
            ))}
            {readUntitledDraft() ? <li>Untitled</li> : null}
          </ul>
          {error ? (
            <WindowNotice
              role="alert"
              testId="workspace-recovery-error"
              message={error}
              onDismiss={() => setError(null)}
            />
          ) : null}
        </ConfirmDialog>
      ) : null}
      {untitledLocationRequested ? (
        <ConfirmDialog
          testId="save-untitled-dialog"
          title="Save Untitled"
          body="Where would you like to save Untitled?"
          confirmLabel="Save to any path"
          others={[{ label: "Save in project", onChoose: () => void saveUntitled("project") }]}
          pending={busy}
          onCancel={() => setUntitledLocationRequested(false)}
          onConfirm={() => void saveUntitled("anywhere")}
        />
      ) : null}
    </>
  )
}
