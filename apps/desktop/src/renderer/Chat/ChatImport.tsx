import { Button, cn } from "@pi-lab/ui"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { Loader2 } from "lucide-react"
import { useState } from "react"
import { useTranslate } from "../i18n/language"
import { useTRPC } from "../trpc/react"
import { RequiresCapability } from "../trpc/serverCapabilities"
import { chatSize } from "./ChatCleanup"
import { CHAT_SEARCH_KEY } from "./useChatResults"

/** Setup uses this Mac. Settings provides the selected machine's client and name. */
export function ChatImport({ machine, className }: { machine: string; className: string }) {
  return (
    <RequiresCapability capability="chat-import">
      <div data-testid="chat-import" className={cn("space-y-3 text-xs", className)}>
        <ImportControls machine={machine} />
      </div>
    </RequiresCapability>
  )
}

/** Hold only the current scan's totals and token. Neither operation runs on mount. */
function ImportControls({ machine }: { machine: string }) {
  const t = useTranslate()
  const trpc = useTRPC()
  const cache = useQueryClient()
  const [includeHeadless, setIncludeHeadless] = useState(false)
  const [excluded, setExcluded] = useState<string[]>([])
  const scan = useMutation(trpc.chat.previewImport.mutationOptions({ gcTime: 0 }))
  const copy = useMutation(
    trpc.chat.importChats.mutationOptions({
      gcTime: 0,
      onSettled: () => {
        scan.reset()
        void cache.invalidateQueries({ queryKey: trpc.chat.pathKey() })
        void cache.invalidateQueries({ queryKey: CHAT_SEARCH_KEY })
      },
    }),
  )
  const busy = scan.isPending || copy.isPending
  const error = scan.error ?? copy.error
  const preview = scan.data
  const rows = (preview?.sources ?? []).map((source) => {
    const count = source.count + (includeHeadless ? source.headlessCount : 0)
    const bytes = source.bytes + (includeHeadless ? source.headlessBytes : 0)
    return { ...source, count, bytes, checked: count > 0 && !excluded.includes(source.app) }
  })
  const apps = rows.filter((row) => row.checked).map((row) => row.app)
  const unreadable = copy.data?.unreadable ?? preview?.unreadable ?? 0
  return (
    <>
      <div className="flex items-center justify-between gap-3">
        <div>
          <p className="text-foreground text-sm">{t("Import chats from other apps")}</p>
          <p className="text-muted-foreground">
            {t(
              "Find chats in agent files on {machine}. Chats can contain secrets. Nothing is imported automatically.",
            ).replace("{machine}", machine)}
          </p>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          data-testid="chat-import-scan"
          disabled={busy}
          onClick={() => {
            setIncludeHeadless(false)
            setExcluded([])
            copy.reset()
            scan.mutate()
          }}
        >
          {t("Find chats")}
        </Button>
      </div>
      {busy && (
        <p
          role="status"
          data-testid="chat-import-busy"
          className="flex items-center gap-2 text-muted-foreground"
        >
          <Loader2 aria-hidden className="size-3.5 animate-spin" />
          {scan.isPending ? t("Finding chats…") : t("Importing chats…")}
        </p>
      )}
      {error && (
        <p role="alert" className="text-destructive">
          {t(error.message)}
        </p>
      )}
      {unreadable > 0 && (
        <p role="status" className="text-destructive">
          {copy.data
            ? t(
                "Could not read all of {count} files. Any messages PI Lab could read were kept.",
              ).replace("{count}", String(unreadable))
            : t("Unreadable files {count}").replace("{count}", String(unreadable))}{" "}
          {t("Check file access and choose Find chats again.")}
        </p>
      )}
      {preview &&
        (rows.length === 0 ? (
          !unreadable && (
            <p role="status" className="text-muted-foreground">
              {t("No chats found.")}
            </p>
          )
        ) : (
          <>
            <table className="w-full text-start tabular-nums">
              <thead className="text-muted-foreground">
                <tr>
                  <th className="text-start font-medium">{t("App")}</th>
                  <th className="px-3 text-end font-medium">{t("Chats")}</th>
                  <th className="text-end font-medium">{t("Size")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {rows.map(({ app, count, bytes, checked, headlessCount, headlessBytes }) => (
                  <tr
                    key={app}
                    data-testid="chat-import-source"
                    className={cn(!count && "text-muted-foreground")}
                  >
                    <td className="py-2">
                      <label className="flex items-center gap-2">
                        <input
                          type="checkbox"
                          checked={checked}
                          disabled={busy || !count}
                          onChange={() =>
                            setExcluded(
                              checked
                                ? [...excluded, app]
                                : excluded.filter((other) => other !== app),
                            )
                          }
                        />
                        <span className="wrap-anywhere">
                          {app}
                          {!includeHeadless && headlessCount > 0 && (
                            <span className="block text-muted-foreground text-[11px]">
                              {t("{count} headless").replace("{count}", String(headlessCount))} ·{" "}
                              {chatSize(headlessBytes)}
                            </span>
                          )}
                        </span>
                      </label>
                    </td>
                    <td className="px-3 text-end">{count}</td>
                    <td
                      className="whitespace-nowrap text-end"
                      title={t("{bytes} bytes").replace("{bytes}", String(bytes))}
                    >
                      {chatSize(bytes)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="flex flex-wrap items-center gap-2">
              <label className="me-auto flex items-center gap-2">
                <input
                  data-testid="chat-import-headless"
                  type="checkbox"
                  checked={includeHeadless}
                  disabled={busy}
                  onChange={(event) => setIncludeHeadless(event.target.checked)}
                />
                {t("Include headless runs")}
              </label>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={busy}
                onClick={() => scan.reset()}
              >
                {t("Cancel")}
              </Button>
              <Button
                type="button"
                size="sm"
                data-testid="chat-import-confirm"
                disabled={busy || apps.length === 0}
                onClick={() => copy.mutate({ token: preview.token, apps, includeHeadless })}
              >
                {t("Import chats")}
              </Button>
            </div>
          </>
        ))}
      {copy.data && (
        <div role="status" data-testid="chat-import-result">
          <p>
            {t("Imported {count}").replace("{count}", String(copy.data.imported))} ·{" "}
            {t("Skipped {count}").replace("{count}", String(copy.data.skipped))}
          </p>
          {copy.data.skipped > 0 && (
            <p className="text-muted-foreground">
              {t(
                "Skipped chats changed or no longer qualify for import. Choose Find chats to refresh the preview.",
              )}{" "}
              {t("Messages already copied were kept.")}
            </p>
          )}
          {copy.data.imported > 0 && (
            <p className="text-muted-foreground">
              {t("In Search chats, choose All projects to find chats marked No project.")}
            </p>
          )}
        </div>
      )}
    </>
  )
}
