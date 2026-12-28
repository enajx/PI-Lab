import { Button, Input } from "@pi-lab/ui"
import { useIsMutating, useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { X } from "lucide-react"
import { useEffect, useId, useRef, useState } from "react"
import { createPortal } from "react-dom"
import type { ProjectZotero } from "../../../../shared/projectZotero"
import { useTranslate } from "../../../i18n/language"
import { WindowNotice } from "../../../notifications/WindowNotice"
import { SetupActionDialog } from "../../../setup/SetupActionDialog"
import { useTRPC } from "../../../trpc/react"
import { useServerCapability } from "../../../trpc/serverCapabilities"
import { LibrarySourceChooser } from "../science/components/ScienceLibrary/components/LibrarySourceChooser"
import { ProjectZoteroFiles } from "./ProjectZoteroFiles"

/** Keep both project controls, file trees and agent reference pickers in sync. */
function useProjectZotero(projectId: string) {
  const trpc = useTRPC()
  const library = trpc.science.library
  const client = useQueryClient()
  const supported = useServerCapability("project-zotero")
  const options = library.projectZotero.queryOptions({ projectId })
  const state = useQuery({ ...options, enabled: supported })
  const onSuccess = (result: ProjectZotero) => {
    client.setQueryData(options.queryKey, result)
    void client.invalidateQueries({ queryKey: trpc.files.tree.queryKey() })
    void client.invalidateQueries({ queryKey: trpc.files.search.queryKey() })
    void client.invalidateQueries({ queryKey: library.resolveFile.queryKey() })
  }
  const refresh = useMutation({
    ...library.refreshProjectZotero.mutationOptions({ onSuccess }),
    mutationKey: [...library.refreshProjectZotero.mutationKey(), projectId],
  })
  return { supported, state, refresh, onSuccess }
}

/** Run once per project open, even if the user has hidden Summary. */
export function RefreshProjectZotero({ projectId }: { projectId: string }) {
  const { supported, state, refresh } = useProjectZotero(projectId)
  const opened = useRef<string | null>(null)
  const refreshFiles = refresh.mutate
  useEffect(() => {
    if (!supported || !state.data || opened.current === projectId) return
    opened.current = projectId
    if (state.data.collections.length) refreshFiles({ projectId })
  }, [supported, state.data, projectId, refreshFiles])
  return refresh.error ? (
    <WindowNotice role="alert" testId="project-zotero-open-error" message={refresh.error.message} />
  ) : null
}

const actionClass =
  "rounded-md border border-border px-2.5 py-1 text-xs hover:bg-accent/60 disabled:opacity-50"

/** A full-height collection list with the same connection controls as Summary. */
export function ProjectZoteroPanel({ projectId }: { projectId: string }) {
  return (
    <div data-testid="panel-zotero" className="min-h-0 flex-1 overflow-y-auto p-3">
      <ProjectZoteroRow projectId={projectId} showFiles />
    </div>
  )
}

/** Project connections apply immediately, independent of unsaved project details. */
export function ProjectZoteroRow({
  projectId,
  showFiles,
}: {
  projectId: string
  showFiles?: boolean
}) {
  const t = useTranslate()
  const library = useTRPC().science.library
  const { supported, state, refresh, onSuccess } = useProjectZotero(projectId)
  const canPreview = useServerCapability("project-zotero-viewer") && showFiles
  const [open, setOpen] = useState(false)
  const save = useMutation(
    library.saveProjectZotero.mutationOptions({
      onSuccess: (result) => {
        onSuccess(result)
        setOpen(false)
      },
    }),
  )
  const refreshing =
    useIsMutating({
      mutationKey: [...library.refreshProjectZotero.mutationKey(), projectId],
      exact: true,
    }) > 0
  if (!supported) return null
  const linked = state.data?.collections.length
  const names = state.data?.collections.map(({ name }) => name).join(", ")
  const error = state.error ?? save.error ?? refresh.error

  return (
    <div data-testid="project-zotero" className="flex min-w-0 flex-col gap-1 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <span className="flex-1 font-medium text-foreground">{t("Zotero")}</span>
        <button
          type="button"
          className={actionClass}
          data-testid="project-zotero-connect"
          disabled={!state.data || save.isPending || refreshing}
          onClick={() => {
            save.reset()
            refresh.reset()
            setOpen(true)
          }}
        >
          {linked ? t("Manage") : t("Connect to library")}
        </button>
        {linked ? (
          <>
            <button
              type="button"
              className={actionClass}
              data-testid="project-zotero-refresh"
              disabled={save.isPending || refreshing}
              onClick={() => {
                save.reset()
                refresh.mutate({ projectId })
              }}
            >
              {refreshing ? t("Refreshing…") : t("Refresh")}
            </button>
            <button
              type="button"
              className={actionClass}
              data-testid="project-zotero-disconnect"
              disabled={save.isPending || refreshing}
              onClick={() => {
                refresh.reset()
                save.mutate({ projectId, keys: [] })
              }}
            >
              {t("Disconnect")}
            </button>
          </>
        ) : null}
      </div>
      {state.data && linked ? (
        <div className="text-muted-foreground">
          {!canPreview && (
            <p title={names} className="truncate">
              {names}
            </p>
          )}
          <p>
            {t("Local attachments")} {state.data.files.length} · {t("Skipped")} {state.data.missing}
          </p>
        </div>
      ) : null}
      {canPreview && state.data && linked ? (
        <ProjectZoteroFiles projectId={projectId} data={state.data} />
      ) : null}
      {error && <WindowNotice role="alert" testId="project-zotero-error" message={error.message} />}
      {open &&
        state.data &&
        createPortal(
          <CollectionPicker
            initial={state.data.collections}
            saving={save.isPending}
            onSave={(keys) => save.mutate({ projectId, keys })}
            onClose={() => {
              save.reset()
              setOpen(false)
            }}
          />,
          document.body,
        )}
    </div>
  )
}

type Collection = ProjectZotero["collections"][number]

/** Browse one level at a time and keep selections visible across levels. */
function CollectionPicker({
  initial,
  saving,
  onSave,
  onClose,
}: {
  initial: Collection[]
  saving: boolean
  onSave: (keys: string[]) => void
  onClose: () => void
}) {
  const t = useTranslate()
  const library = useTRPC().science.library
  const client = useQueryClient()
  const [selected, setSelected] = useState(initial)
  const [trail, setTrail] = useState<Collection[]>([])
  const searchId = useId()
  const [search, setSearch] = useState("")
  const status = useQuery(library.getStatus.queryOptions())
  const connect = useMutation(
    library.connect.mutationOptions({
      onSuccess: () => client.invalidateQueries({ queryKey: library.pathKey() }),
    }),
  )
  const hasZotero = status.data?.connected && status.data.kind === "zotero"
  const list = useQuery({
    ...library.listCollections.queryOptions({ parentKey: trail.at(-1)?.key }),
    enabled: !!hasZotero,
    staleTime: 0,
  })
  const visible = list.data?.ok
    ? list.data.collections.filter(({ name }) =>
        name.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()),
      )
    : []
  const error =
    status.error?.message ??
    list.error?.message ??
    (list.data && !list.data.ok
      ? (list.data.message ?? t("Could not load Zotero collections."))
      : null)
  const navigate = (next: Collection[]) => {
    setTrail(next)
    setSearch("")
  }
  const remove = (key: string) => setSelected(selected.filter((c) => c.key !== key))
  return (
    <SetupActionDialog
      title={t("Zotero library")}
      pending={saving || connect.isPending}
      onClose={onClose}
    >
      <div data-testid="project-zotero-dialog" className="flex flex-col gap-3 text-xs">
        {status.isPending && t("Loading…")}
        {status.data && !status.data.connected && (
          <LibrarySourceChooser
            zoteroOnly
            onConnect={(values) => connect.mutate(values)}
            isPending={connect.isPending}
            error={connect.error?.message}
          />
        )}
        {status.data?.kind === "folder" &&
          t("To use Zotero, change the library source in Settings.")}
        {hasZotero && (
          <>
            <label htmlFor={searchId} className="flex flex-col gap-1">
              {t("Find a collection by name")}
              <Input
                id={searchId}
                value={search}
                onChange={(event) => setSearch(event.target.value)}
              />
            </label>
            {trail.length > 0 && (
              <div className="flex items-center gap-2">
                <Button size="sm" variant="ghost" onClick={() => navigate(trail.slice(0, -1))}>
                  {t("Back")}
                </Button>
                <span className="truncate">{trail.map(({ name }) => name).join(" / ")}</span>
              </div>
            )}
            <div className="max-h-52 overflow-y-auto">
              {list.isPending && t("Loading…")}
              {visible.map(({ key, name, subcollectionCount }) => (
                <div key={key} className="flex min-h-8 items-center justify-between gap-2">
                  <label className="flex min-w-0 items-center gap-2">
                    <input
                      type="checkbox"
                      data-collection-key={key}
                      checked={selected.some((c) => c.key === key)}
                      onChange={(e) =>
                        e.target.checked ? setSelected([...selected, { key, name }]) : remove(key)
                      }
                    />
                    <span className="truncate" title={name}>
                      {name}
                    </span>
                  </label>
                  {subcollectionCount > 0 && (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => navigate([...trail, { key, name }])}
                    >
                      {t("Subcollections")}
                    </Button>
                  )}
                </div>
              ))}
              {list.data?.ok && !visible.length && t("No matching collections")}
            </div>
            {selected.length > 0 && (
              <div className="flex max-h-24 flex-wrap gap-1 overflow-auto">
                {selected.map(({ key, name }) => (
                  <button
                    type="button"
                    className="flex min-w-0 items-center gap-1 rounded-md bg-muted px-2 py-1"
                    key={key}
                    aria-label={`${t("Remove")} ${name}`}
                    onClick={() => remove(key)}
                  >
                    <span className="truncate">{name}</span>
                    <X className="size-3 shrink-0" aria-hidden />
                  </button>
                ))}
              </div>
            )}
            <p className="text-muted-foreground">
              {t("Select subcollections separately.")}{" "}
              {t(
                "The zotero folder contains symbolic links to the original files. Project agents can read and change those files.",
              )}
            </p>
            <div className="flex justify-end gap-2">
              <Button size="sm" variant="outline" disabled={saving} onClick={onClose}>
                {t("Cancel")}
              </Button>
              <Button
                size="sm"
                data-testid="project-zotero-save"
                disabled={saving || !selected.length}
                onClick={() => onSave(selected.map(({ key }) => key))}
              >
                {saving ? t("Saving…") : initial.length ? t("Save") : t("Connect")}
              </Button>
            </div>
          </>
        )}
        {error && <WindowNotice role="alert" testId="project-zotero-list-error" message={error} />}
      </div>
    </SetupActionDialog>
  )
}
