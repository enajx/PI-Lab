import { useQuery } from "@tanstack/react-query"
import { useEffect, useId, useMemo, useRef, useState } from "react"
import type { ProjectZoteroFile } from "../../shared/projectZotero"
import { useTranslate } from "../i18n/language"
import { useTRPC } from "../trpc/react"
import { useServerCapability } from "../trpc/serverCapabilities"

/** Only offer links from the current project and a server that supports them. */
export function useProjectZotero(projectId: string | undefined) {
  const supported = useServerCapability("project-zotero") && !!projectId
  const links = useQuery(
    useTRPC().science.library.projectZotero.queryOptions(
      { projectId: projectId ?? "" },
      { enabled: supported },
    ),
  )
  return {
    files: supported && !links.error ? (links.data?.files ?? []) : [],
    error: supported ? (links.error?.message ?? null) : null,
  }
}

/** Match each word anywhere in a file's display fields. */
export function filterZoteroFiles(files: ProjectZoteroFile[], query: string): ProjectZoteroFile[] {
  const terms = query.toLowerCase().trim().split(/\s+/)
  if (!terms[0]) return files
  return files.filter(({ title, authors, year, filename, collection }) => {
    const fields = [title, ...authors, year, filename, collection].join(" ").toLowerCase()
    return terms.every((term) => fields.includes(term))
  })
}

/** The textarea and terminal own typing and focus. Both can select without sending. */
export function useZoteroPicker(
  files: ProjectZoteroFile[],
  query: string | null,
  onPick: (path: string) => void,
  onClose: () => void,
) {
  const t = useTranslate()
  const id = useId()
  const selected = useRef<HTMLButtonElement>(null)
  const [highlight, setHighlight] = useState(0)
  const matches = useMemo(
    () => (query === null ? [] : filterZoteroFiles(files, query)),
    [files, query],
  )
  const shown = matches.slice(0, 50)
  const open = query !== null && files.length > 0
  const index = Math.min(highlight, shown.length - 1)
  const activeId = index >= 0 ? `${id}-${index}` : undefined
  // biome-ignore lint/correctness/useExhaustiveDependencies: restart at the first match when typing.
  useEffect(() => setHighlight(0), [query])
  // biome-ignore lint/correctness/useExhaustiveDependencies: scroll when keyboard selection changes.
  useEffect(() => selected.current?.scrollIntoView({ block: "nearest" }), [activeId])

  function keyDown(key: string): boolean {
    if (!open) return false
    if (key === "Escape" || (key === "Enter" && index < 0)) {
      onClose()
      return true
    }
    if (index < 0) return false
    if (key === "ArrowUp" || key === "ArrowDown") {
      setHighlight((index + (key === "ArrowUp" ? -1 : 1) + shown.length) % shown.length)
      return true
    }
    const file = shown[index]
    if ((key === "Enter" || key === "Tab") && file) {
      onPick(file.path)
      return true
    }
    return false
  }

  const menu = open ? (
    <div
      data-testid="zotero-picker"
      className="absolute bottom-full start-0 z-40 mb-1 w-full max-w-lg rounded-lg border border-border bg-popover p-1 text-popover-foreground text-xs shadow-xl"
    >
      <div className="flex gap-2 px-2 py-1 text-muted-foreground">
        <span className="shrink-0">{t("Zotero files")}</span>
        <span className="truncate whitespace-pre">@{query}</span>
        {matches.length > shown.length && (
          <span className="ms-auto">
            {shown.length}/{matches.length}
          </span>
        )}
      </div>
      <div
        role="listbox"
        id={id}
        aria-label={t("Zotero files")}
        tabIndex={-1}
        className="max-h-[min(35vh,16rem)] overflow-y-auto"
      >
        {shown.length === 0 && (
          <p className="px-2 py-1 text-muted-foreground">{t("No matching files")}</p>
        )}
        {shown.map((file, i) => (
          <button
            key={file.path}
            type="button"
            role="option"
            id={`${id}-${i}`}
            aria-selected={index === i}
            ref={index === i ? selected : null}
            tabIndex={-1}
            title={file.path}
            onMouseDown={(event) => event.preventDefault()}
            onMouseMove={() => setHighlight(i)}
            onClick={() => onPick(file.path)}
            className="block w-full rounded px-2 py-1.5 text-start aria-selected:bg-accent"
          >
            <span className="block truncate font-medium">{file.title || file.filename}</span>
            <span className="block truncate text-muted-foreground">
              {[file.authors.join(", "), file.year, file.collection, file.filename]
                .filter(Boolean)
                .join(" · ")}
            </span>
          </button>
        ))}
      </div>
    </div>
  ) : null
  return { menu, keyDown, listId: open ? id : undefined, activeId }
}
