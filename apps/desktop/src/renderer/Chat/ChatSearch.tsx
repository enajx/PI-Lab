import { Button, cn } from "@pi-lab/ui"
import { type QueryClient, useQueries, useQueryClient } from "@tanstack/react-query"
import { useNavigate } from "@tanstack/react-router"
import { Search } from "lucide-react"
import {
  createContext,
  type KeyboardEvent,
  lazy,
  type ReactNode,
  Suspense,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react"
import type { ChatSearchHit, PastSession } from "../../shared/clientApi"
import { usePopupDismiss } from "../components/usePopupDismiss"
import { useInterfaceLanguage, useTranslate } from "../i18n/language"
import { localServerOff } from "../machines/localServer"
import { machineRuntime } from "../machines/machineRuntime"
import {
  MachineScope,
  type MachineSummary,
  useMachineScope,
  useMachines,
} from "../machines/machines"
import { projectRoute } from "../machines/projectRoute"
import { WindowNotice } from "../notifications/WindowNotice"
import type { PiLabTrpcClient } from "../trpc/client"
import { useTRPCClient } from "../trpc/react"
import { useServerCapability } from "../trpc/serverCapabilities"
import { CHAT_SEARCH_KEY, type SearchServer, useChatResults } from "./useChatResults"

export type SavedChatTarget = Pick<PastSession, "chatId" | "title"> & {
  itemId?: string
  commandSnippet?: string
}

export interface ChatMatch {
  itemId: string
  request: number
  commandSnippet?: string
}

/** Show the starting app once, with the agent name when it adds information. */
export function chatSource({
  agentLabel,
  sourceApp,
}: Pick<PastSession, "agentLabel" | "sourceApp">): string {
  if (!sourceApp || sourceApp === agentLabel) return agentLabel
  return sourceApp.startsWith(`${agentLabel} `) ? sourceApp : `${agentLabel} · ${sourceApp}`
}

/** Keep only the matched command excerpt in memory. A saved message already has its full text. */
function savedChatTarget(hit: ChatSearchHit | PastSession): SavedChatTarget {
  if (!("itemId" in hit)) return { chatId: hit.chatId, title: hit.title }
  return {
    chatId: hit.chatId,
    title: hit.title,
    itemId: hit.itemId,
    commandSnippet: hit.kind === "tool-call" ? hit.snippet : undefined,
  }
}

interface SearchContext {
  local: PiLabTrpcClient | null
  machines: MachineSummary[]
  openGlobal: () => void
  select: (machineId: string | null, hit: ChatSearchHit | PastSession, origin?: QueryClient) => void
  pending: { machineId: string | null; projectId: string; target: SavedChatTarget } | null
  clear: () => void
}
const SearchContext = createContext<SearchContext | null>(null)
const NoProjectChat = lazy(() => import("./NoProjectChat"))

/** The shell owns the local client even when the current project uses a remote machine. */
export function ChatSearchProvider({ children }: { children: ReactNode }) {
  const t = useTranslate()
  const local = useTRPCClient()
  const machines = useMachines(false)
  const navigate = useNavigate()
  const [open, setOpen] = useState(false)
  const [pending, setPending] = useState<SearchContext["pending"]>(null)
  const [unassigned, setUnassigned] = useState<{
    machineId: string | null
    target: SavedChatTarget
    origin?: QueryClient
  } | null>(null)
  const panel = useRef<HTMLDivElement>(null)
  usePopupDismiss(open && !unassigned, [panel], () => setOpen(false))
  const select = (
    machineId: string | null,
    hit: ChatSearchHit | PastSession,
    origin?: QueryClient,
  ) => {
    if (!hit.projectId) {
      setUnassigned({ machineId, target: savedChatTarget(hit), origin })
      return
    }
    setUnassigned(null)
    setOpen(false)
    setPending({ machineId, projectId: hit.projectId, target: savedChatTarget(hit) })
    void navigate(projectRoute(machineId, hit.projectId))
  }
  return (
    <SearchContext.Provider
      value={{
        local: localServerOff() ? null : local,
        machines: machines ?? [],
        openGlobal: () => setOpen(true),
        pending,
        select,
        clear: () => setPending(null),
      }}
    >
      {children}
      {open ? (
        <div
          hidden={!!unassigned}
          className="fixed inset-0 z-50 flex items-start justify-center bg-black/40 pt-[12vh]"
        >
          <div
            ref={panel}
            role="dialog"
            aria-modal="true"
            aria-label={t("Search chats")}
            className="flex max-h-[60vh] w-full max-w-xl flex-col overflow-hidden rounded-lg border border-border bg-popover p-4 shadow-2xl"
          >
            <ChatSearch visible />
          </div>
        </div>
      ) : null}
      {unassigned && (
        <MachineScope machineId={unassigned.machineId}>
          <Suspense fallback={null}>
            <NoProjectChat
              target={unassigned.target}
              onBack={() => {
                // All projects may belong to a different client from the deleted chat.
                void unassigned.origin?.invalidateQueries({ queryKey: CHAT_SEARCH_KEY })
                setUnassigned(null)
              }}
              onLaunch={() => {
                setUnassigned(null)
                setOpen(false)
              }}
            />
          </Suspense>
        </MachineScope>
      )}
    </SearchContext.Provider>
  )
}

/** List scratch sessions even when the user does not remember any words to search for. */
function UnassignedChats({ servers }: { servers: SearchServer[] }) {
  const context = useContext(SearchContext)
  const cache = useQueryClient()
  const t = useTranslate()
  const [language] = useInterfaceLanguage()
  const results = useQueries({
    queries: servers.map(({ machineId, client }) => ({
      queryKey: [...CHAT_SEARCH_KEY, "no-project", machineId, !!client],
      enabled: !!client,
      queryFn: async ({ signal }: { signal: AbortSignal }) => {
        if (!client) return []
        const hello = await client.server.hello.query(undefined, { signal })
        return hello.capabilities.includes("chat-import")
          ? client.chat.unassigned.query(undefined, { signal })
          : []
      },
      gcTime: 0,
      retry: false,
    })),
  })
  const chats = results
    .flatMap(({ data }, index) => {
      const server = servers[index]
      return server && data ? data.map((chat) => ({ chat, server })) : []
    })
    .sort((a, b) => b.chat.lastActivity - a.chat.lastActivity)
  const date = new Intl.DateTimeFormat(language, { dateStyle: "medium" })
  return (
    <div className="min-h-0 overflow-auto text-sm">
      {results.map(
        ({ error }, index) =>
          error && (
            <WindowNotice
              key={servers[index]?.machineId ?? "local"}
              role="alert"
              testId="unassigned-chats-error"
              message={`${servers[index]?.name} · ${error.message}`}
            />
          ),
      )}
      {chats.map(({ chat, server }) => (
        <button
          key={JSON.stringify([server.machineId, chat.chatId])}
          type="button"
          data-testid="unassigned-chat"
          className="block w-full rounded-md px-3 py-2 text-start hover:bg-accent"
          onClick={() => context?.select(server.machineId, chat, cache)}
        >
          <span className="block truncate text-muted-foreground text-xs">
            {servers.length > 1 ? `${server.name} · ` : ""}
            {t("No project")} · {chatSource(chat)} · {date.format(chat.lastActivity)}
          </span>
          <span className="mt-1 block truncate">{chat.title}</span>
        </button>
      ))}
    </div>
  )
}

/** With the local server off, the palette can still search a supported remote. */
export function useGlobalChatSearch(): (() => void) | null {
  const context = useContext(SearchContext)
  const supported = useServerCapability("chat-search")
  const remotes = useQueries({
    queries: supported
      ? []
      : (context?.machines ?? [])
          .filter((machine) => machine.state === "connected")
          .map((machine) => ({
            queryKey: ["chat-search-capability", machine.machineId],
            queryFn: async ({ signal }: { signal: AbortSignal }) => {
              const hello = await machineRuntime(machine.machineId).client.server.hello.query(
                undefined,
                { signal },
              )
              return hello.capabilities.includes("chat-search")
            },
            retry: false,
            gcTime: 0,
          })),
  })
  return context && (supported || remotes.some((reply) => reply.data)) ? context.openGlobal : null
}

/** Open linked history in the project on the machine that owns the current session. */
export function useOpenSavedChat(): ((chat: PastSession) => void) | undefined {
  const context = useContext(SearchContext)
  const machineId = useMachineScope()?.machineId ?? null
  return context ? (chat) => context.select(machineId, chat) : undefined
}

/** Consume a selection only in its destination project, never in a same-id project elsewhere. */
export function useSelectedChat(
  projectId: string,
  ready: boolean,
  onOpen: (target: SavedChatTarget) => void,
) {
  const context = useContext(SearchContext)
  const machineId = useMachineScope()?.machineId ?? null
  useEffect(() => {
    const pending = context?.pending
    if (!ready || !pending || pending.machineId !== machineId || pending.projectId !== projectId)
      return
    context.clear()
    onOpen(pending.target)
  }, [context, projectId, machineId, ready, onOpen])
}

/** Search above Past sessions, or as an All projects dialog without a current workspace. */
export function ChatSearch({
  projectId,
  visible,
  focusSearch,
  onOpen,
  children,
}: {
  projectId?: string
  visible: boolean
  focusSearch?: number
  onOpen?: (target: SavedChatTarget) => void
  children?: ReactNode
}) {
  const t = useTranslate()
  const [language] = useInterfaceLanguage()
  const context = useContext(SearchContext)
  const machineId = useMachineScope()?.machineId ?? null
  const client = useTRPCClient()
  const cache = useQueryClient()
  const [value, setValue] = useState("")
  const [all, setAll] = useState(!projectId)
  const [index, setIndex] = useState(0)
  const input = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const focused = useRef<number | undefined>(undefined)
  const term = value.trim()
  const scope = all ? undefined : projectId
  const servers: SearchServer[] = []
  if (scope) {
    const machine = context?.machines.find((machine) => machine.machineId === machineId)
    servers.push({
      machineId,
      name: machine?.name ?? t("This Mac"),
      client: machine && machine.state !== "connected" ? null : client,
    })
  } else {
    if (context?.local !== null)
      servers.push({ machineId: null, name: t("This Mac"), client: context?.local ?? client })
    for (const machine of context?.machines ?? [])
      servers.push({
        machineId: machine.machineId,
        name: machine.name,
        client: machine.state === "connected" ? machineRuntime(machine.machineId).client : null,
      })
  }
  const { hits, errors, pending, showMore } = useChatResults(servers, visible ? term : "", scope)
  const selected = Math.min(index, Math.max(hits.length - 1, 0))
  useEffect(() => {
    if (!visible) return
    if (!projectId) input.current?.focus()
    else if (focusSearch !== undefined && focused.current !== focusSearch) {
      setAll(false)
      // The dock attaches the tab after its first render. Focus it once it is laid out.
      const frame = requestAnimationFrame(() => {
        input.current?.focus()
        input.current?.select()
        focused.current = focusSearch
      })
      return () => cancelAnimationFrame(frame)
    }
  }, [visible, projectId, focusSearch])
  const choose = (position: number) => {
    const entry = hits[position]
    if (!entry) return
    if (onOpen && entry.server.machineId === machineId && entry.hit.projectId === projectId)
      onOpen(savedChatTarget(entry.hit))
    else context?.select(entry.server.machineId, entry.hit, cache)
  }
  const setScope = (next: boolean) => {
    setAll(next)
    setIndex(0)
    input.current?.focus()
  }
  const keyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return
    if (event.key === "Enter") {
      event.preventDefault()
      choose(selected)
    } else if (event.key === "Tab" && projectId && !event.shiftKey) {
      event.preventDefault()
      setScope(!all)
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault()
      const next = Math.max(
        0,
        Math.min(hits.length - 1, selected + (event.key === "ArrowDown" ? 1 : -1)),
      )
      setIndex(next)
      list.current
        ?.querySelector<HTMLElement>(`[data-index="${next}"]`)
        ?.scrollIntoView({ block: "nearest" })
    } else if (event.key === "Escape" && projectId) {
      event.preventDefault()
      setValue("")
    }
  }
  const date = new Intl.DateTimeFormat(language, {
    year: "numeric",
    month: "short",
    day: "numeric",
  })
  return (
    <>
      <div className="mb-2 flex shrink-0 items-center gap-2 rounded-md border border-border bg-background px-3 focus-within:ring-1 focus-within:ring-ring">
        <Search className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        <input
          type="search"
          autoComplete="off"
          spellCheck={false}
          maxLength={512}
          ref={input}
          value={value}
          placeholder={t("Search chats")}
          aria-label={t("Search chats")}
          data-testid="chat-search-input"
          className="w-full bg-transparent py-2 text-sm outline-none placeholder:text-muted-foreground"
          onChange={(event) => {
            setValue(event.target.value)
            setIndex(0)
          }}
          onKeyDown={keyDown}
        />
      </div>
      <div className="mb-2 flex shrink-0 flex-wrap items-center gap-1 text-muted-foreground text-xs">
        {projectId ? (
          <button
            type="button"
            data-testid="chat-search-project"
            aria-pressed={!all}
            className="rounded px-2 py-1 hover:bg-accent aria-pressed:bg-muted aria-pressed:text-foreground"
            onClick={() => setScope(false)}
          >
            {t("This project")}
          </button>
        ) : null}
        <button
          type="button"
          data-testid="chat-search-all"
          aria-pressed={all}
          className="rounded px-2 py-1 hover:bg-accent aria-pressed:bg-muted aria-pressed:text-foreground"
          onClick={() => setScope(true)}
        >
          {t("All projects")}
        </button>
        {projectId ? <span className="ms-1 opacity-70">{t("Tab to switch")}</span> : null}
      </div>
      {!term ? (
        <>
          {all && visible && <UnassignedChats servers={servers} />}
          {children}
        </>
      ) : (
        <div ref={list} className="min-h-0 overflow-auto text-sm">
          {[...errors].map(([key, message]) => (
            <WindowNotice
              key={key ?? "local"}
              role="alert"
              testId="chat-search-error"
              message={message}
            />
          ))}
          {hits.map(({ hit, server }, position) => (
            <button
              key={JSON.stringify([server.machineId, hit.chatId, hit.itemId])}
              type="button"
              data-index={position}
              data-testid="chat-search-hit"
              onClick={() => choose(position)}
              onMouseEnter={() => setIndex(position)}
              className={cn(
                "block w-full rounded-md px-3 py-2 text-start",
                position === selected ? "bg-accent" : "hover:bg-accent/60",
              )}
            >
              <span className="block truncate text-muted-foreground text-xs">
                {all && servers.length > 1 ? `${server.name} · ` : ""}
                {hit.projectId ? hit.projectName : t("No project")} · {chatSource(hit)} ·{" "}
                {date.format(hit.at)}
              </span>
              <span className="mt-1 block line-clamp-2 break-words">{hit.snippet}</span>
            </button>
          ))}
          {pending ? (
            <p role="status" className="py-2 text-muted-foreground">
              {t("Searching…")}
            </p>
          ) : hits.length === 0 && errors.size === 0 ? (
            <p data-testid="chat-search-empty" className="py-2 text-muted-foreground">
              {t("No matching chats.")}
            </p>
          ) : null}
          {showMore ? (
            <Button
              size="sm"
              variant="ghost"
              disabled={pending}
              data-testid="chat-search-more"
              onClick={showMore}
            >
              {t("Show more")}
            </Button>
          ) : null}
        </div>
      )}
    </>
  )
}
