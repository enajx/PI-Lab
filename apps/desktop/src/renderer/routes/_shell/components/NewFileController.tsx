import { useMutation, useQuery } from "@tanstack/react-query"
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react"
import { ConfirmDialog } from "../../../components/ConfirmDialog"
import { translateKnownError } from "../../../i18n/errors"
import { useInterfaceLanguage, useTranslate } from "../../../i18n/language"
import { WindowNotice } from "../../../notifications/WindowNotice"
import { useDisplayPath } from "../../../trpc/displayPath"
import { useTRPC } from "../../../trpc/react"

export interface NewFileResult {
  projectId: string
  relPath: string
}

export interface NewFileRequest {
  onCreated: (created: NewFileResult) => void
  onCancel?: () => void
  /** Project already in context when the save request started. */
  initialProjectId?: string
}

interface NewFileController {
  openNewFile: (request: NewFileRequest) => void
  chooseNewFile: (projectId: string) => Promise<NewFileResult | null>
}

const NewFileControllerContext = createContext<NewFileController | null>(null)

/**
 * App-global project/path flow for creating a file. The file is created in a
 * project's main workspace before the caller navigates, so PI Lab never mounts
 * an editor outside the project view.
 */
export function NewFileControllerProvider({ children }: { children: ReactNode }) {
  const t = useTranslate()
  const toDisplayPath = useDisplayPath()
  const [language] = useInterfaceLanguage()
  const trpc = useTRPC()
  const projectsQuery = useQuery(trpc.projects.list.queryOptions())
  const [request, setRequest] = useState<NewFileRequest | null>(null)
  const [projectId, setProjectId] = useState("")
  const [relPath, setRelPath] = useState("")
  const field = useRef<HTMLElement | null>(null)
  const setField = (node: HTMLElement | null): void => {
    field.current = node
  }
  const ensureMain = useMutation(trpc.workspaces.ensureMain.mutationOptions())
  const createFile = useMutation(trpc.files.createFile.mutationOptions())
  const open = request !== null
  const pending = ensureMain.isPending || createFile.isPending
  const error = projectsQuery.error ?? ensureMain.error ?? createFile.error

  const close = (): void => {
    request?.onCancel?.()
    setRequest(null)
  }
  const chooseNewFile = useCallback(
    (initialProjectId: string): Promise<NewFileResult | null> =>
      new Promise((resolve) => {
        setRequest({ initialProjectId, onCreated: resolve, onCancel: () => resolve(null) })
      }),
    [],
  )

  useEffect(() => {
    if (open) return
    setProjectId("")
    setRelPath("")
    ensureMain.reset()
    createFile.reset()
  }, [open, ensureMain.reset, createFile.reset])

  useEffect(() => {
    if (!open) return
    setProjectId(request.initialProjectId ?? "")
  }, [open, request])

  const submit = (): void => {
    const path = relPath.trim()
    ensureMain.mutate(
      { projectId },
      {
        onSuccess: (workspace) => {
          createFile.mutate(
            { workspaceId: workspace.id, relPath: path },
            {
              onSuccess: (created) => {
                request?.onCreated({ projectId, relPath: created.relPath })
                setRequest(null)
              },
            },
          )
        },
      },
    )
  }

  return (
    <NewFileControllerContext.Provider value={{ openNewFile: setRequest, chooseNewFile }}>
      {children}
      {open ? (
        <ConfirmDialog
          testId="new-file-dialog"
          title={t("New file")}
          body={t("Choose a project and create a relative path inside it.")}
          confirmLabel={pending ? t("Creating…") : t("Create and open")}
          confirmDisabled={!projectsQuery.data?.length || !projectId || !relPath.trim()}
          pending={pending}
          field={field}
          onCancel={close}
          onConfirm={submit}
        >
          {projectsQuery.isError ? null : projectsQuery.isPending ? (
            <p className="rounded-md border border-border bg-muted/30 px-3 py-2 text-muted-foreground text-xs">
              {t("Loading projects…")}
            </p>
          ) : projectsQuery.data?.length === 0 ? (
            <p className="rounded-md border border-border bg-muted/30 px-3 py-2 text-muted-foreground text-xs">
              {t("Add a project before creating a file.")}
            </p>
          ) : (
            <>
              <label className="flex flex-col gap-1 font-medium">
                {t("Project")}
                <select
                  ref={request.initialProjectId ? undefined : setField}
                  value={projectId}
                  onChange={(event) => setProjectId(event.target.value)}
                  disabled={pending}
                  className="rounded-md border border-border bg-background px-2 py-1 font-normal text-xs outline-none focus:border-ring"
                >
                  <option value="">{t("Choose a project…")}</option>
                  {(projectsQuery.data ?? []).map((project) => (
                    <option key={project.id} value={project.id}>
                      {project.name}
                      {project.archivedAt ? ` (${t("hidden")})` : ""} —{" "}
                      {toDisplayPath(project.repoPath)}
                    </option>
                  ))}
                </select>
              </label>

              <label className="flex flex-col gap-1 font-medium">
                {t("File name")}
                <input
                  ref={request.initialProjectId ? setField : undefined}
                  type="text"
                  value={relPath}
                  onChange={(event) => setRelPath(event.target.value)}
                  disabled={pending}
                  placeholder="notes/idea.md"
                  className="rounded-md border border-border bg-background px-2 py-1 font-normal text-xs outline-none focus:border-ring"
                />
              </label>
            </>
          )}

          {error && !pending ? (
            <WindowNotice
              role="alert"
              testId="new-file-error"
              message={translateKnownError(language, error.message)}
              key={Math.max(ensureMain.submittedAt, createFile.submittedAt)}
            />
          ) : null}
        </ConfirmDialog>
      ) : null}
    </NewFileControllerContext.Provider>
  )
}

export function useNewFileController(): NewFileController {
  const controller = useContext(NewFileControllerContext)
  if (!controller) {
    throw new Error("useNewFileController must be used within NewFileControllerProvider")
  }
  return controller
}

/** The isolated project-workspace tests mount without the shell providers. */
export function useOptionalNewFileController(): NewFileController | null {
  return useContext(NewFileControllerContext)
}
