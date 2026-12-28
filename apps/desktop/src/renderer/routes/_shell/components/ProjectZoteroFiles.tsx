import { useLocation, useNavigate } from "@tanstack/react-router"
import { ChevronRight, FolderOpen, Library } from "lucide-react"
import { useEffect, useRef, useState } from "react"
import { createPortal } from "react-dom"
import {
  type ProjectZotero,
  type ProjectZoteroFile,
  projectZoteroCollectionKey,
} from "../../../../shared/projectZotero"
import { usePopupDismiss } from "../../../components/usePopupDismiss"
import { fileIconUrl } from "../../../Editor/components/FileTree/fileIcons"
import { useTranslate } from "../../../i18n/language"
import { useMachineScope } from "../../../machines/machines"
import { isProjectPath, projectRoute } from "../../../machines/projectRoute"
import { openProjectZoteroFile } from "../projects/-pendingOpenFile"
import { useOpenInLibrary } from "./useOpenInLibrary"

interface FileMenu {
  file: ProjectZoteroFile
  trigger: HTMLButtonElement
  x: number
  y: number
}

/** Use the Files panel's glyphs and distinguish common paper formats by colour. */
function attachmentColor(filename: string): string {
  switch (filename.split(".").at(-1)?.toLowerCase()) {
    case "pdf":
      return "text-rose-600 dark:text-rose-400"
    case "md":
    case "markdown":
      return "text-sky-700 dark:text-sky-400"
    case "html":
    case "htm":
      return "text-amber-700 dark:text-amber-400"
    default:
      return "text-muted-foreground"
  }
}

/** The Summary and Zotero panels share the project's saved collection index. */
export function ProjectZoteroFiles({
  projectId,
  data,
}: {
  projectId: string
  data: ProjectZotero
}) {
  const t = useTranslate()
  const navigate = useNavigate()
  const inProject = useLocation({ select: (location) => isProjectPath(location.pathname) })
  const machineId = useMachineScope()?.machineId ?? null
  const openInLibrary = useOpenInLibrary(projectId)
  const [menu, setMenu] = useState<FileMenu | null>(null)
  const popup = useRef<HTMLDivElement>(null)
  usePopupDismiss(!!menu, [popup], () => setMenu(null))
  useEffect(() => {
    if (menu) popup.current?.querySelector("button")?.focus()
  }, [menu])
  const grouped = new Map<string, ProjectZoteroFile[]>()
  for (const file of data.files) {
    const key =
      projectZoteroCollectionKey(file.path) ??
      data.collections.find((c) => c.name === file.collection)?.key
    if (!key) continue
    const files = grouped.get(key) ?? []
    files.push(file)
    grouped.set(key, files)
  }
  return (
    <div className="mt-1 min-w-0 divide-y divide-border">
      {data.collections.map(({ key, name }) => {
        const files = grouped.get(key) ?? []
        return (
          <details key={key} open className="group/collection py-1">
            <summary className="flex cursor-pointer list-none items-center gap-1.5 rounded-md px-1 py-1.5 text-foreground hover:bg-accent/60 [&::-webkit-details-marker]:hidden">
              <ChevronRight
                aria-hidden
                className="size-3 shrink-0 text-muted-foreground group-open/collection:rotate-90"
              />
              <FolderOpen aria-hidden className="size-4 shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1 truncate font-medium" title={name}>
                {name}
              </span>
              <span className="px-1 text-muted-foreground tabular-nums">{files.length}</span>
            </summary>
            {!files.length && (
              <p className="ps-6 py-1 text-muted-foreground">{t("No local attachments")}</p>
            )}
            {files.map((file) => {
              const { filename, title, authors, year } = file
              const citation = [authors.join(", "), year].filter(Boolean).join(" · ")
              const label = title || filename
              return (
                <button
                  key={file.path}
                  type="button"
                  data-testid="project-zotero-file"
                  className="flex w-full min-w-0 items-start gap-2 rounded-md px-1.5 py-2 text-start hover:bg-accent/70 focus-visible:bg-accent focus-visible:outline-none"
                  title={[label, citation, filename !== label ? filename : ""]
                    .filter(Boolean)
                    .join("\n")}
                  onClick={() => {
                    openProjectZoteroFile(projectId, file)
                    if (!inProject) void navigate(projectRoute(machineId, projectId))
                  }}
                  onContextMenu={(event) => {
                    event.preventDefault()
                    event.stopPropagation()
                    setMenu({
                      file,
                      trigger: event.currentTarget,
                      x: event.clientX,
                      y: event.clientY,
                    })
                  }}
                  onKeyDown={(event) => {
                    if (event.key !== "ContextMenu" && !(event.key === "F10" && event.shiftKey))
                      return
                    event.preventDefault()
                    const { left, bottom } = event.currentTarget.getBoundingClientRect()
                    setMenu({ file, trigger: event.currentTarget, x: left, y: bottom })
                  }}
                >
                  <span
                    aria-hidden
                    className={`mt-0.5 grid size-7 shrink-0 place-items-center rounded-md bg-current/10 ${attachmentColor(filename)}`}
                  >
                    <span
                      className="size-[18px] bg-current"
                      style={{ mask: `url("${fileIconUrl(filename)}") center / contain no-repeat` }}
                    />
                  </span>
                  <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="line-clamp-2 break-words font-medium text-foreground">
                      {label}
                    </span>
                    {citation && <span className="truncate text-muted-foreground">{citation}</span>}
                    {filename !== label && (
                      <span className="truncate text-[11px] text-muted-foreground">{filename}</span>
                    )}
                  </span>
                </button>
              )
            })}
          </details>
        )
      })}
      {menu &&
        createPortal(
          <div
            role="menu"
            aria-label={menu.file.filename}
            ref={popup}
            className="app-no-drag fixed z-50 w-48 rounded-lg border border-border bg-popover p-1 text-popover-foreground text-sm shadow-xl"
            style={{
              left: Math.max(0, Math.min(menu.x, window.innerWidth - 200)),
              top: Math.max(0, Math.min(menu.y, window.innerHeight - 64)),
            }}
            onKeyDown={(e) => {
              if (e.key === "Escape") menu.trigger.focus()
            }}
          >
            <button
              type="button"
              role="menuitem"
              className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-start hover:bg-accent focus-visible:bg-accent"
              onClick={() => {
                setMenu(null)
                openInLibrary(menu.file)
              }}
            >
              <Library aria-hidden className="size-4 shrink-0" />
              {t("Open in Library")}
            </button>
          </div>,
          document.body,
        )}
    </div>
  )
}
