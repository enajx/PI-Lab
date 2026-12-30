import { Button } from "@pi-lab/ui"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { Download } from "lucide-react"
import { useState } from "react"
import type { ExperimentItem } from "../../../shared/experimentPanel"
import { useTranslate } from "../../i18n/language"
import { useTRPC } from "../../trpc/react"
import { usePanelInput } from "./panelInput"

interface Props {
  projectId: string
  item: ExperimentItem
}

/** A short transfer size, with enough precision to compare large files. */
function size(bytes: number): string {
  const unit = Math.min(4, Math.floor(Math.log2(Math.max(1, bytes)) / 10))
  return `${(bytes / 1024 ** unit).toLocaleString(undefined, { maximumFractionDigits: 1 })} ${["B", "KiB", "MiB", "GiB", "TiB"][unit]}`
}

/** A preview is valid for just this experiment and its current settings. */
export function Fetch({ projectId, item }: Props) {
  const input = usePanelInput(projectId)
  if (!item.server || /^local\b/i.test(item.server.trim())) return null
  return (
    <RemoteFiles
      key={JSON.stringify([input, item.id, item.server])}
      input={{ ...input, id: item.id }}
      server={item.server}
    />
  )
}

/** List remote files only on request. The user can choose individual files or select all. */
function RemoteFiles({
  input,
  server,
}: {
  input: ReturnType<typeof usePanelInput> & { id: string }
  server: string
}) {
  const t = useTranslate()
  const trpc = useTRPC()
  const api = trpc.science.experiments
  const client = useQueryClient()
  const [selected, setSelected] = useState(new Set<string>())
  const [filter, setFilter] = useState("")
  const preview = useMutation(api.fetchPreview.mutationOptions())
  const fetch = useMutation(
    api.fetchFiles.mutationOptions({
      onSuccess: async () => {
        preview.reset()
        await Promise.all([
          client.invalidateQueries({ queryKey: api.pathKey() }),
          client.invalidateQueries({ queryKey: trpc.science.analysis.listFiles.queryKey() }),
        ])
      },
    }),
  )
  const files = preview.data?.files ?? []
  const visible = files.filter((file) =>
    file.path.toLowerCase().includes(filter.toLowerCase().trim()),
  )
  const bytes = files.reduce((sum, file) => sum + (selected.has(file.path) ? file.bytes : 0), 0)
  const busy = preview.isPending || fetch.isPending
  const error = preview.error ?? fetch.error
  return (
    <section className="grid min-w-0 gap-2 rounded-lg border border-border p-3 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-medium">
          {t("Remote files")} · {server}
        </span>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={() => {
            fetch.reset()
            setSelected(new Set())
            setFilter("")
            preview.mutate(input)
          }}
        >
          {preview.isPending
            ? t("Checking…")
            : preview.data
              ? t("Refresh preview")
              : t("Preview remote files")}
        </Button>
      </div>
      {error && (
        <p className="break-words text-destructive" role="alert">
          {error.message}
        </p>
      )}
      {fetch.data && (
        <p role="status">
          {t("Fetched")} {fetch.data.copied} {fetch.data.copied === 1 ? t("file") : t("files")} ·{" "}
          {size(fetch.data.bytes)}
        </p>
      )}
      {preview.data && (
        <>
          <p className="text-muted-foreground">
            {t("Destination")} <code className="text-foreground">{preview.data.destination}</code> ·{" "}
            {t("Existing files skipped")} {preview.data.skipped}
          </p>
          {files.length === 0 ? (
            <p>{t("No new files to fetch.")}</p>
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="search"
                  className="min-w-0 flex-1 rounded-md border border-border bg-background px-2 py-1"
                  placeholder={t("Filter files")}
                  aria-label={t("Filter files")}
                  value={filter}
                  onChange={(event) => setFilter(event.target.value)}
                />
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={busy}
                  onClick={() => setSelected(new Set(visible.map((file) => file.path)))}
                >
                  {filter.trim() ? t("Select matches") : t("Select all")}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={busy || !selected.size}
                  onClick={() => setSelected(new Set())}
                >
                  {t("Clear")}
                </Button>
              </div>
              <div className="max-h-56 divide-y divide-border overflow-auto">
                {visible.slice(0, 500).map((file) => (
                  <label key={file.path} className="flex cursor-pointer items-center gap-2 py-1.5">
                    <input
                      type="checkbox"
                      aria-label={file.path}
                      disabled={busy}
                      checked={selected.has(file.path)}
                      onChange={(event) => {
                        const next = new Set(selected)
                        if (event.target.checked) next.add(file.path)
                        else next.delete(file.path)
                        setSelected(next)
                      }}
                    />
                    <span className="min-w-0 flex-1 break-all font-mono">{file.path}</span>
                    <span className="text-muted-foreground tabular-nums">{size(file.bytes)}</span>
                  </label>
                ))}
                {visible.length > 500 && (
                  <p>{t("Showing the first 500 matches. Filter to narrow the list.")}</p>
                )}
                {!visible.length && <p>{t("No matching files.")}</p>}
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-muted-foreground tabular-nums">
                  {selected.size} / {files.length} {t("selected")} · {size(bytes)}
                </span>
                <Button
                  type="button"
                  size="sm"
                  disabled={busy || !selected.size}
                  onClick={() => {
                    if (preview.data)
                      fetch.mutate({
                        ...input,
                        sourceKey: preview.data.sourceKey,
                        files: Array.from(selected),
                      })
                  }}
                >
                  <Download className="mr-1 size-3.5" aria-hidden />
                  {fetch.isPending ? t("Fetching…") : t("Fetch selected")}
                </Button>
              </div>
            </>
          )}
        </>
      )}
    </section>
  )
}
