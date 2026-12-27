import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Pencil, Plus, Search, X } from "lucide-react"
import { useLayoutEffect, useRef, useState } from "react"
import { createPortal } from "react-dom"
import { defaultReactionShortcuts, isReactionEmoji } from "../../shared/chatReactions"
import { useInterfaceLanguage, useTranslate } from "../i18n/language"
import { WindowNotice } from "../notifications/WindowNotice"
import { useTRPC } from "../trpc/react"

const button =
  "grid size-7 shrink-0 cursor-pointer place-items-center rounded-md hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
type PickerMode = "send" | "edit"

/** Each message owns its pending send. Load the catalog only when opening the picker. */
export function ReactionBar({
  shortcuts,
  onReact,
}: {
  shortcuts?: string[]
  onReact: (emoji: string) => Promise<void>
}) {
  const t = useTranslate()
  const choices = shortcuts ?? defaultReactionShortcuts
  const [picker, setPicker] = useState<PickerMode | null>(null)
  const [sending, setSending] = useState<string | null>(null)
  const pending = sending !== null
  const [error, setError] = useState<string | null>(null)

  function send(emoji: string): void {
    setPicker(null)
    setSending(emoji)
    setError(null)
    void onReact(emoji)
      .catch((cause: unknown) => setError(String(cause)))
      .finally(() => setSending(null))
  }

  return (
    <>
      <div className="app-no-drag pointer-events-none absolute -top-3 end-0 z-10 flex max-w-full items-center overflow-x-auto rounded-xl border border-border bg-popover p-0.5 text-popover-foreground opacity-0 shadow-sm transition-opacity focus-within:pointer-events-auto focus-within:opacity-100 group-hover/reply:pointer-events-auto group-hover/reply:opacity-100">
        {choices.map((emoji) => (
          <button
            key={emoji}
            type="button"
            className={button}
            aria-label={t("React with {emoji}").replace("{emoji}", emoji)}
            disabled={pending}
            onClick={() => send(emoji)}
          >
            {emoji}
          </button>
        ))}
        <button
          type="button"
          className={button}
          aria-label={t("More reactions")}
          title={t("More reactions")}
          disabled={pending}
          onClick={() => setPicker("send")}
        >
          <Plus className="size-4" aria-hidden />
        </button>
        <button
          type="button"
          className={button}
          aria-label={t("Edit shortcuts")}
          title={t("Edit shortcuts")}
          disabled={pending}
          onClick={() => setPicker("edit")}
        >
          <Pencil className="size-3.5 text-muted-foreground" aria-hidden />
        </button>
      </div>
      {sending && (
        <span
          data-testid="reaction-pending"
          aria-busy="true"
          className="mt-1 inline-block animate-pulse rounded-full border border-border bg-muted/60 px-2 py-0.5 text-sm motion-reduce:animate-none"
        >
          {sending}
        </span>
      )}
      {picker && (
        <EmojiPicker
          shortcuts={choices}
          mode={picker}
          onClose={() => setPicker(null)}
          onReact={send}
        />
      )}
      {error && (
        <WindowNotice
          role="alert"
          testId="reaction-error"
          message={error}
          onDismiss={() => setError(null)}
        />
      )}
    </>
  )
}

// Load only the current interface language. Emojibase has no Arabic catalog.
const english = () => import("emojibase-data/en/compact.json")
const catalogs = {
  en: english,
  ar: english,
  es: () => import("emojibase-data/es/compact.json"),
  nb: () => import("emojibase-data/nb/compact.json"),
  "zh-CN": () => import("emojibase-data/zh/compact.json"),
  ko: () => import("emojibase-data/ko/compact.json"),
  ja: () => import("emojibase-data/ja/compact.json"),
}

/** Search Unicode sequences and their names, including skin tones and joined emoji. */
async function loadEmoji(language: keyof typeof catalogs) {
  const data = (await catalogs[language]()).default
  return data
    .flatMap((entry) => [entry, ...(entry.skins ?? [])])
    .filter((entry) => isReactionEmoji(entry.unicode))
    .map(({ unicode, label, tags }) => ({
      unicode,
      label,
      keywords: [unicode, label, ...(tags ?? [])].join(" ").toLowerCase(),
    }))
}

const batch = 128

/** The same picker either sends immediately or replaces a single global shortcut. */
function EmojiPicker({
  shortcuts,
  mode,
  onClose,
  onReact,
}: {
  shortcuts: string[]
  mode: PickerMode
  onClose: () => void
  onReact: (emoji: string) => void
}) {
  const t = useTranslate()
  const [language] = useInterfaceLanguage()
  const dialog = useRef<HTMLDialogElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const [slot, setSlot] = useState(0)
  const [query, setQuery] = useState("")
  const [limit, setLimit] = useState(batch)
  const trpc = useTRPC()
  const client = useQueryClient()
  const save = useMutation(
    trpc.settings.updateEditor.mutationOptions({
      onSuccess: async () => {
        await client.invalidateQueries({ queryKey: trpc.settings.get.queryKey() })
        onClose()
      },
    }),
  )
  const catalog = useQuery({
    queryKey: ["reaction-emoji", language],
    queryFn: () => loadEmoji(language),
    staleTime: Infinity,
  })
  useLayoutEffect(() => {
    const node = dialog.current
    node?.showModal()
    search.current?.focus()
    return () => node?.close()
  }, [])

  function choose(emoji: string): void {
    if (mode === "send") {
      onReact(emoji)
      return
    }
    const shortcutsNext = [...shortcuts]
    const previous = shortcutsNext[slot]
    if (!previous || previous === emoji) {
      onClose()
      return
    }
    const duplicate = shortcuts.indexOf(emoji)
    if (duplicate !== -1) shortcutsNext[duplicate] = previous
    shortcutsNext[slot] = emoji
    save.mutate({ chatReactionShortcuts: shortcutsNext })
  }

  const term = query.trim().toLowerCase()
  const matches = catalog.data?.filter((entry) => entry.keywords.includes(term))
  const title = mode === "edit" ? t("Edit shortcuts") : t("Choose an emoji")
  const error = catalog.error ?? save.error
  return createPortal(
    <dialog
      ref={dialog}
      aria-modal="true"
      aria-label={title}
      className="app-no-drag m-auto max-h-[calc(100vh-2rem)] w-[22rem] max-w-[calc(100vw-2rem)] rounded-xl border border-border bg-popover text-popover-foreground shadow-xl backdrop:bg-background/50"
      onCancel={(event) => {
        event.preventDefault()
        if (!save.isPending) onClose()
      }}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !save.isPending) onClose()
      }}
    >
      <fieldset disabled={save.isPending} className="min-w-0 space-y-2 p-3">
        <div className="flex items-center justify-between">
          <h2 className="font-semibold text-sm">{title}</h2>
          <button type="button" className={button} aria-label={t("Close")} onClick={onClose}>
            <X className="size-4" aria-hidden />
          </button>
        </div>
        {mode === "edit" && (
          <>
            <p className="text-muted-foreground text-xs">{t("Choose a shortcut to replace")}</p>
            <div className="flex gap-2">
              {shortcuts.map((emoji, index) => (
                <button
                  type="button"
                  key={emoji}
                  aria-pressed={slot === index}
                  aria-label={t("Replace {emoji}").replace("{emoji}", emoji)}
                  className="size-9 cursor-pointer rounded-lg bg-muted text-lg hover:bg-accent aria-pressed:ring-2 aria-pressed:ring-brand"
                  onClick={() => {
                    setSlot(index)
                    search.current?.focus()
                  }}
                >
                  {emoji}
                </button>
              ))}
            </div>
          </>
        )}
        <label className="flex items-center gap-2 rounded-lg border border-border bg-background px-2 py-1.5 focus-within:border-brand">
          <Search className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          <input
            ref={search}
            className="min-w-0 flex-1 text-sm outline-none"
            value={query}
            placeholder={t("Search emoji")}
            aria-label={t("Search emoji")}
            onChange={(event) => {
              setQuery(event.target.value)
              setLimit(batch)
            }}
          />
        </label>
        {error && (
          <p role="alert" className="text-destructive text-xs">
            {error.message}
          </p>
        )}
        <div
          key={query}
          className="grid h-64 grid-cols-8 content-start overflow-y-auto overscroll-contain p-1"
          onScroll={(event) => {
            const node = event.currentTarget
            if (
              matches &&
              limit < matches.length &&
              node.scrollHeight - node.scrollTop - node.clientHeight < 120
            )
              setLimit(limit + batch)
          }}
        >
          {catalog.isPending && (
            <p className="col-span-full text-muted-foreground text-sm">{t("Loading…")}</p>
          )}
          {matches?.length === 0 && (
            <p className="col-span-full text-muted-foreground text-sm">{t("No matching emoji")}</p>
          )}
          {matches?.slice(0, limit).map(({ unicode, label }) => (
            <button
              type="button"
              key={unicode}
              title={label}
              aria-label={label}
              className="h-9 cursor-pointer rounded-lg text-xl hover:bg-accent focus-visible:bg-accent"
              onClick={() => choose(unicode)}
            >
              {unicode}
            </button>
          ))}
        </div>
      </fieldset>
    </dialog>,
    document.body,
  )
}
