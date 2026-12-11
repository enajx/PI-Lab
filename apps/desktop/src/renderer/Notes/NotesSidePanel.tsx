import { useQuery } from "@tanstack/react-query"
import { useNavigate } from "@tanstack/react-router"
import {
  ArrowLeft,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  FileText,
  Folder,
  FolderGit2,
} from "lucide-react"
import { useState } from "react"
import { useTranslate } from "../i18n/language"
import { projectRoute } from "../machines/projectRoute"
import type { NotesPanel } from "../preferences/preferences"
import { useTRPC } from "../trpc/react"

/** The folder the files view shows: the vault, or a project picked in the projects view. */
export type PanelRoot =
  | { kind: "vault"; dir: string; label: string }
  | { kind: "project"; dir: string; label: string; projectId: string }

/**
 * Notes mode's right panel, like Obsidian's file view: "Files" is a folder tree
 * of the vault (or of a project picked under "Projects"), with only folders and
 * Markdown files; "Projects" lists the machine's projects.
 */
export function NotesSidePanel({
  machineId,
  panel,
  onPanel,
  root,
  rootFailed,
  onRoot,
  activePath,
  displayPath,
  onOpen,
}: {
  machineId: string | null
  panel: NotesPanel
  onPanel: (panel: NotesPanel) => void
  root: PanelRoot | null
  /** No folder to show: the default notes folder failed and no vault is open. */
  rootFailed: boolean
  /** Show a project's files, or null to go back to the vault. */
  onRoot: (root: PanelRoot | null) => void
  activePath: string | null
  displayPath: (path: string) => string
  onOpen: (path: string) => void
}) {
  const t = useTranslate()
  const trpc = useTRPC()
  const navigate = useNavigate()
  const projects = useQuery({ ...trpc.projects.list.queryOptions(), enabled: panel === "projects" })
  const tab = (id: NotesPanel, label: string) => (
    <button
      type="button"
      data-testid={`notes-panel-${id}`}
      aria-pressed={panel === id}
      onClick={() => onPanel(id)}
      className={`rounded px-2 py-0.5 text-xs ${panel === id ? "bg-selected text-foreground" : "text-muted-foreground hover:bg-accent/60"}`}
    >
      {label}
    </button>
  )
  return (
    <aside
      data-testid="notes-side-panel"
      className="flex w-72 shrink-0 flex-col overflow-hidden border-border border-l bg-sidebar"
    >
      <div className="flex h-9 shrink-0 items-center gap-1 border-border border-b px-2">
        {tab("files", t("Files"))}
        {tab("projects", t("Projects"))}
      </div>
      {panel === "projects" ? (
        <div className="min-h-0 flex-1 overflow-y-auto py-1">
          {projects.isPending ? (
            <p className="px-3 py-2 text-muted-foreground text-xs">{t("Loading projects…")}</p>
          ) : projects.isError ? (
            <p role="alert" className="px-3 py-2 text-destructive text-xs">
              {projects.error.message}
            </p>
          ) : projects.data.length === 0 ? (
            <p className="px-3 py-2 text-muted-foreground text-xs">{t("No projects yet.")}</p>
          ) : (
            projects.data
              .filter((project) => !project.archivedAt)
              .map((project) => (
                <div key={project.id} className="group flex items-center pr-1 hover:bg-accent/60">
                  <button
                    type="button"
                    data-testid="notes-project"
                    title={displayPath(project.repoPath)}
                    onClick={() => {
                      onRoot({
                        kind: "project",
                        dir: project.repoPath,
                        label: project.name,
                        projectId: project.id,
                      })
                      onPanel("files")
                    }}
                    className="flex min-w-0 flex-1 items-center gap-2 px-3 py-1 text-left text-sm"
                  >
                    <FolderGit2 className="size-3.5 shrink-0 text-muted-foreground" />
                    <span className="truncate">{project.name}</span>
                  </button>
                  <button
                    type="button"
                    title={t("Open project")}
                    aria-label={t("Open project")}
                    onClick={() => void navigate(projectRoute(machineId, project.id))}
                    className="invisible rounded p-1 text-muted-foreground group-hover:visible hover:bg-accent"
                  >
                    <ExternalLink className="size-3" />
                  </button>
                </div>
              ))
          )}
        </div>
      ) : root === null ? (
        <p className="px-3 py-2 text-muted-foreground text-xs">
          {rootFailed ? t("Open a vault to see its notes.") : t("Loading…")}
        </p>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="flex shrink-0 items-center gap-1 px-2 pt-2 pb-1">
            {root.kind === "project" ? (
              <button
                type="button"
                data-testid="notes-back-to-vault"
                title={t("Back to the vault")}
                aria-label={t("Back to the vault")}
                onClick={() => onRoot(null)}
                className="rounded p-0.5 text-muted-foreground hover:bg-accent"
              >
                <ArrowLeft className="size-3.5" />
              </button>
            ) : null}
            <span
              data-testid="notes-root"
              title={displayPath(root.dir)}
              className="truncate font-medium text-muted-foreground text-xs"
            >
              {root.kind === "project" ? root.label : displayPath(root.dir)}
            </span>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto pb-2">
            <FolderChildren dir={root.dir} depth={0} activePath={activePath} onOpen={onOpen} />
          </div>
        </div>
      )}
    </aside>
  )
}

/** The folders and notes in `dir`; folders open on click and list their own children. */
function FolderChildren({
  dir,
  depth,
  activePath,
  onOpen,
}: {
  dir: string
  depth: number
  activePath: string | null
  onOpen: (path: string) => void
}) {
  const t = useTranslate()
  const trpc = useTRPC()
  const tree = useQuery(trpc.notes.tree.queryOptions({ dir }))
  const [openDirs, setOpenDirs] = useState<ReadonlySet<string>>(new Set())
  const indent = { paddingLeft: `${0.75 + depth * 0.85}rem` }
  if (tree.isPending)
    return (
      <p style={indent} className="py-1 text-muted-foreground text-xs">
        {t("Loading…")}
      </p>
    )
  if (tree.isError)
    return (
      <p
        role="alert"
        style={indent}
        className="cursor-text select-text py-1 pr-2 text-destructive text-xs"
      >
        {tree.error.message}
      </p>
    )
  if (!tree.data.exists)
    return (
      <p
        data-testid="notes-folder-missing"
        style={indent}
        className="py-1 pr-2 text-muted-foreground text-xs"
      >
        {t("This folder does not exist yet. The first note saved here creates it.")}
      </p>
    )
  if (tree.data.entries.length === 0 && depth === 0)
    return (
      <p style={indent} className="py-1 pr-2 text-muted-foreground text-xs">
        {t("No notes here yet.")}
      </p>
    )
  return (
    <ul>
      {tree.data.entries.map((entry) => {
        const open = openDirs.has(entry.path)
        return (
          <li key={entry.path}>
            <button
              type="button"
              data-testid="notes-tree-entry"
              data-kind={entry.kind}
              style={indent}
              title={entry.name}
              onClick={() => {
                if (entry.kind === "file") onOpen(entry.path)
                else {
                  const next = new Set(openDirs)
                  if (open) next.delete(entry.path)
                  else next.add(entry.path)
                  setOpenDirs(next)
                }
              }}
              className={`flex w-full items-center gap-1.5 py-0.5 pr-2 text-left text-sm ${entry.path === activePath ? "bg-selected text-selected-accent-foreground" : "hover:bg-accent/60"}`}
            >
              {entry.kind === "dir" ? (
                <>
                  {open ? (
                    <ChevronDown className="size-3 shrink-0 text-muted-foreground" />
                  ) : (
                    <ChevronRight className="size-3 shrink-0 text-muted-foreground" />
                  )}
                  <Folder className="size-3.5 shrink-0 text-muted-foreground" />
                </>
              ) : (
                <FileText className="ml-[1.125rem] size-3.5 shrink-0 text-muted-foreground" />
              )}
              <span className="truncate">
                {entry.kind === "file"
                  ? entry.name.replace(/\.(md|markdown|qmd)$/i, "")
                  : entry.name}
              </span>
            </button>
            {entry.kind === "dir" && open ? (
              <FolderChildren
                dir={entry.path}
                depth={depth + 1}
                activePath={activePath}
                onOpen={onOpen}
              />
            ) : null}
          </li>
        )
      })}
    </ul>
  )
}
