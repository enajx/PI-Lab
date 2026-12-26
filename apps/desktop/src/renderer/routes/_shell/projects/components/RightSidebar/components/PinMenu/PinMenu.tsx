import { cn } from "@pi-lab/ui"
import { useQuery } from "@tanstack/react-query"
import { Check, X } from "lucide-react"
import { type KeyboardEvent, useEffect, useRef, useState } from "react"
import { useTranslate } from "../../../../../../../i18n/language"
import { WindowNotice } from "../../../../../../../notifications/WindowNotice"
import { useTRPC } from "../../../../../../../trpc/react"

/** One row of the pin menu's tab list. `label` is already translated. */
export interface PinMenuTab {
  id: string
  label: string
  shown: boolean
  /** The last shown tab cannot be hidden. */
  disabled: boolean
  disabledReason?: string
}

const DEBOUNCE_MS = 120

/** Search for files, manage existing pins and toggle sidebar tabs. */
export function PinMenu({
  workspaceId,
  tabs,
  onToggleTab,
  onPinFile,
  pinnedFiles,
  onUnpinFile,
}: {
  workspaceId: string
  tabs: PinMenuTab[]
  onToggleTab: (id: string) => void
  onPinFile: (relPath: string) => void
  pinnedFiles: string[]
  onUnpinFile: (relPath: string) => void
}) {
  const t = useTranslate()
  const trpc = useTRPC()
  const [query, setQuery] = useState("")
  const [debounced, setDebounced] = useState("")
  const [highlight, setHighlight] = useState(0)
  const inputRef = useRef<HTMLInputElement | null>(null)

  useEffect(() => {
    inputRef.current?.focus()
  }, [])
  useEffect(() => {
    const id = window.setTimeout(() => setDebounced(query), DEBOUNCE_MS)
    return () => window.clearTimeout(id)
  }, [query])

  const searching = query.trim().length > 0
  const ready = searching && query === debounced
  const search = useQuery(
    trpc.files.search.queryOptions(
      { workspaceId, query: debounced, limit: 50 },
      { staleTime: 5_000, enabled: ready },
    ),
  )
  const hits = ready ? (search.data?.hits ?? []) : []
  const rowCount = searching ? hits.length : tabs.length

  const chooseTab = (index: number) => {
    const tab = tabs[index]
    if (tab && !tab.disabled) onToggleTab(tab.id)
  }

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown") {
      event.preventDefault()
      setHighlight((value) => Math.min(value + 1, Math.max(rowCount - 1, 0)))
    } else if (event.key === "ArrowUp") {
      event.preventDefault()
      setHighlight((value) => Math.max(value - 1, 0))
    } else if (event.key === "Enter") {
      event.preventDefault()
      if (searching) {
        const hit = hits[highlight]
        if (hit) onPinFile(hit.relPath)
      } else {
        chooseTab(highlight)
      }
    }
  }

  const rowClass = (index: number) =>
    cn(
      "flex w-full items-center gap-2 rounded px-2 py-1 text-start text-xs transition-colors",
      index === highlight ? "bg-accent text-foreground" : "text-muted-foreground",
    )

  return (
    <div
      data-testid="pin-menu"
      className="absolute inset-x-1 top-9 z-50 flex max-h-[calc(100%-2.75rem)] flex-col overflow-hidden rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-xl"
    >
      <input
        ref={inputRef}
        data-testid="pin-menu-search"
        aria-label={t("Search for files to pin on the right side panel")}
        value={query}
        onChange={(event) => {
          setQuery(event.target.value)
          setHighlight(0)
        }}
        onKeyDown={onKeyDown}
        placeholder={t("Search for files to pin on the right side panel")}
        className="mt-1 shrink-0 rounded border border-border bg-transparent px-2 py-1 text-foreground text-xs outline-none placeholder:text-muted-foreground focus:border-primary"
      />
      <div className="min-h-0 overflow-y-auto">
        {ready && search.isError ? (
          <WindowNotice
            role="alert"
            testId="pin-menu-error"
            message={`${t("File search failed:")} ${search.error.message}`}
          />
        ) : null}
        {ready && search.data?.partial ? (
          <WindowNotice
            role="alert"
            testId="pin-menu-partial"
            message={`${t("Some folders could not be searched:")} ${search.data.skipped.join(", ")}`}
          />
        ) : null}
        {ready && search.isSuccess ? (
          <ul className="pt-1">
            {hits.length === 0 ? (
              <li
                data-testid="pin-menu-empty"
                className="px-2 py-1 text-muted-foreground/70 text-xs"
              >
                {t("No matching files")}
              </li>
            ) : (
              hits.map((hit, index) => {
                return (
                  <li key={hit.relPath}>
                    <button
                      type="button"
                      data-testid="pin-menu-result"
                      data-rel-path={hit.relPath}
                      data-highlighted={index === highlight}
                      data-feature-label={hit.relPath}
                      data-feature-help={t("Pin to right side panel")}
                      title={hit.relPath}
                      onClick={() => onPinFile(hit.relPath)}
                      onMouseEnter={() => setHighlight(index)}
                      className={rowClass(index)}
                    >
                      <span className="truncate font-medium text-foreground">
                        {hit.relPath.split("/").pop()}
                      </span>
                      <span className="truncate text-muted-foreground/70">
                        {hit.relPath.includes("/")
                          ? hit.relPath.slice(0, hit.relPath.lastIndexOf("/"))
                          : ""}
                      </span>
                    </button>
                  </li>
                )
              })
            )}
          </ul>
        ) : null}
        {pinnedFiles.length > 0 ? (
          <ul aria-label={t("Pinned files")} className="mt-1 border-border border-t pt-1">
            {pinnedFiles.map((relPath) => (
              <li
                key={relPath}
                className="flex items-center justify-between gap-2 px-2 py-1 text-xs"
              >
                <span title={relPath} className="min-w-0 truncate">
                  {relPath}
                </span>
                <button
                  type="button"
                  aria-label={`${t("Unpin ")}${relPath}`}
                  title={t("Unpin panel")}
                  onClick={() => onUnpinFile(relPath)}
                  className="flex size-5 shrink-0 items-center justify-center rounded hover:bg-accent"
                >
                  <X className="size-3" aria-hidden />
                </button>
              </li>
            ))}
          </ul>
        ) : null}
        {tabs.length > 0 ? (
          <div role="menu" aria-label={t("Tabs")} className="shrink-0 border-border border-t pt-1">
            {tabs.map((tab, index) => (
              <button
                key={tab.id}
                type="button"
                role="menuitemcheckbox"
                aria-checked={tab.shown}
                disabled={tab.disabled}
                data-testid={`pin-menu-tab-${tab.id}`}
                data-tab-id={tab.id}
                data-highlighted={!searching && index === highlight}
                data-feature-label={tab.label}
                title={tab.disabledReason}
                data-feature-help={tab.disabledReason ?? t("Show or hide this tab in the panel")}
                onClick={() => chooseTab(index)}
                onMouseEnter={() => !searching && setHighlight(index)}
                className={cn(rowClass(index), "disabled:cursor-not-allowed disabled:opacity-60")}
              >
                <span
                  className={cn(
                    "flex size-3.5 shrink-0 items-center justify-center rounded border",
                    tab.shown
                      ? "border-primary bg-primary text-primary-foreground"
                      : "border-border",
                  )}
                >
                  {tab.shown ? <Check className="size-2.5" aria-hidden /> : null}
                </span>
                <span className="min-w-0 truncate">{tab.label}</span>
              </button>
            ))}
          </div>
        ) : null}
      </div>
    </div>
  )
}
