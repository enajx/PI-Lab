import { useQueries } from "@tanstack/react-query"
import { useEffect, useState } from "react"
import type { ChatSearchHit } from "../../shared/clientApi"
import { useTranslate } from "../i18n/language"
import type { PiLabTrpcClient } from "../trpc/client"

export const CHAT_SEARCH_KEY = ["chat-search"] as const
const PAGE_SIZE = 50
const SEARCH_TIMEOUT_MS = 4000

export interface SearchServer {
  machineId: string | null
  name: string
  client: PiLabTrpcClient | null
}

interface SearchPage {
  server: SearchServer
  offset: number
}

/** An unresponsive socket must not block the other machines or leave a queued search. */
function readPage(
  { server, offset }: SearchPage,
  query: string,
  projectId: string | undefined,
  signal: AbortSignal,
  t: (text: string) => string,
): Promise<ChatSearchHit[]> {
  const client = server.client
  if (!client) return Promise.reject(new Error(t("Disconnected")))
  const controller = new AbortController()
  const cancel = () => controller.abort()
  signal.addEventListener("abort", cancel, { once: true })
  const options = { signal: controller.signal }
  const search = async () => {
    if (!projectId) {
      const hello = await client.server.hello.query(undefined, options)
      if (!hello.capabilities.includes("chat-search"))
        throw new Error(t("This server does not support chat search."))
    }
    controller.signal.throwIfAborted()
    return client.chat.search.query(
      { query, ...(projectId ? { projectId } : {}), offset, limit: PAGE_SIZE + 1 },
      options,
    )
  }
  let timer: ReturnType<typeof setTimeout>
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error(t("Search timed out.")))
      cancel()
    }, SEARCH_TIMEOUT_MS)
  })
  return Promise.race([search(), timeout]).finally(() => {
    clearTimeout(timer)
    signal.removeEventListener("abort", cancel)
  })
}

/** Query each machine independently, keeping the current pages in memory only while visible. */
export function useChatResults(
  servers: SearchServer[],
  term: string,
  projectId: string | undefined,
) {
  const t = useTranslate()
  const [request, setRequest] = useState<{ term: string; projectId?: string } | null>(null)
  const [offsets, setOffsets] = useState(new Map<string | null, number>())
  useEffect(() => {
    setOffsets(new Map())
    setRequest(null)
    if (!term) return
    const timer = setTimeout(() => setRequest({ term, projectId }), 160)
    return () => clearTimeout(timer)
  }, [term, projectId])
  const ready = request?.term === term && request.projectId === projectId
  const pages: SearchPage[] = ready
    ? servers.flatMap((server) => {
        const last = offsets.get(server.machineId) ?? 0
        return Array.from({ length: last / PAGE_SIZE + 1 }, (_, i) => ({
          server,
          offset: i * PAGE_SIZE,
        }))
      })
    : []
  const replies = useQueries({
    queries: pages.map((page) => ({
      queryKey: [
        ...CHAT_SEARCH_KEY,
        page.server.machineId,
        !!page.server.client,
        projectId,
        term,
        page.offset,
      ],
      queryFn: ({ signal }: { signal: AbortSignal }) => readPage(page, term, projectId, signal, t),
      staleTime: Infinity,
      gcTime: 0,
      networkMode: "always" as const,
      retry: false,
    })),
  })
  const hits: { server: SearchServer; hit: ChatSearchHit }[] = []
  const errors = new Map<string | null, string>()
  const more = new Map<string | null, number>()
  replies.forEach((result, index) => {
    const page = pages[index]
    if (!page) return
    const { server, offset } = page
    if (result.error) errors.set(server.machineId, `${server.name}: ${result.error.message}`)
    if (!result.data) return
    for (const hit of result.data.slice(0, PAGE_SIZE)) hits.push({ server, hit })
    if (result.data.length > PAGE_SIZE && offset === (offsets.get(server.machineId) ?? 0))
      more.set(server.machineId, offset + PAGE_SIZE)
  })
  hits.sort(
    (a, b) =>
      b.hit.at - a.hit.at ||
      a.hit.chatId.localeCompare(b.hit.chatId) ||
      a.hit.itemId.localeCompare(b.hit.itemId),
  )
  return {
    hits,
    errors,
    pending: !ready || replies.some((reply) => reply.isPending),
    showMore: more.size ? () => setOffsets(new Map([...offsets, ...more])) : null,
  }
}
