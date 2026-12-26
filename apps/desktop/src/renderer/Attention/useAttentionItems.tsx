import { useQueries, useQuery } from "@tanstack/react-query"
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo } from "react"
import type { AttentionItem } from "../../shared/attention"
import { machineRuntime } from "../machines/machineRuntime"
import { MACHINES_REFRESH_MS, useMachines, whileMachinesAdded } from "../machines/machines"
import { DEFAULT_EXPERIMENT_RUNS_FILE, useExperimentRunsFile } from "../preferences/preferences"
import { useTRPC, useTRPCClient } from "../trpc/react"
import { isWaitingAgent, type MachineItem, type WaitingAgent } from "./attentionList"

/** How often every machine's list is read again. */
export const ATTENTION_REFRESH_MS = 5_000

/** One machine's list: whether it could be read and the error of the last read. */
export interface AttentionSource {
  machineId: string | null
  name: string | null
  /** The last read failed; the items shown are the last ones it gave (none before the first). */
  error: string | null
  loading: boolean
}

/** A triage change on the machine that owns the item. */
export type TriageAction =
  | { action: "dismiss" }
  | { action: "snooze"; until: number }
  | { action: "restore" }

function machineItems(
  items: readonly AttentionItem[] | undefined,
  machineId: string | null,
  machineName: string | null,
): MachineItem[] {
  return (items ?? []).map((item) => ({ ...item, machineId, machineName }))
}

/**
 * Action needed's items from this Mac's server and every added machine's server,
 * each read every {@link ATTENTION_REFRESH_MS}. A machine that cannot be read
 * keeps its last items and reports its error. `triage` sends a change to the
 * item's own machine and reads that machine again.
 */
function useAttentionQueries(interval: number | false): {
  items: MachineItem[]
  sources: AttentionSource[]
  triage: (item: MachineItem, change: TriageAction) => Promise<void>
  /** Approve the repo signal command of a `signal` item waiting for approval, on its machine. */
  approveSignal: (item: MachineItem) => Promise<void>
} {
  const trpc = useTRPC()
  const localClient = useTRPCClient()
  const [runsFile] = useExperimentRunsFile()
  const input = { experimentsRelPath: runsFile.trim() || DEFAULT_EXPERIMENT_RUNS_FILE }
  const refresh = {
    refetchInterval: interval,
    refetchOnMount: "always",
    refetchIntervalInBackground: true,
  } as const
  const local = useQuery({
    ...trpc.attention.list.queryOptions(input),
    ...refresh,
    refetchOnWindowFocus: true,
  })
  const machines = useMachines(interval ? whileMachinesAdded(MACHINES_REFRESH_MS) : false) ?? []
  const remote = useQueries({
    queries: machines.map((machine) => ({
      queryKey: ["attention", machine.machineId, input.experimentsRelPath],
      queryFn: () => machineRuntime(machine.machineId).client.attention.list.query(input),
      ...refresh,
      retry: false,
    })),
  })

  const items = useMemo(
    () => [
      ...machineItems(local.data, null, null),
      ...machines.flatMap((machine, index) =>
        machineItems(remote[index]?.data, machine.machineId, machine.name),
      ),
    ],
    [local.data, machines, remote],
  )
  const sources: AttentionSource[] = [
    {
      machineId: null,
      name: null,
      error: local.error ? local.error.message : null,
      loading: local.isPending,
    },
    ...machines.map((machine, index) => {
      const query = remote[index]
      return {
        machineId: machine.machineId,
        name: machine.name,
        error: query?.error ? query.error.message : null,
        loading: query?.isPending ?? true,
      }
    }),
  ]

  const refetchLocal = local.refetch
  const clientOf = useCallback(
    (item: MachineItem) =>
      item.machineId === null ? localClient : machineRuntime(item.machineId).client,
    [localClient],
  )
  const refetchOf = useCallback(
    async (item: MachineItem) => {
      if (item.machineId === null) await refetchLocal()
      else {
        const index = machines.findIndex((machine) => machine.machineId === item.machineId)
        await remote[index]?.refetch()
      }
    },
    [machines, refetchLocal, remote],
  )
  const triage = useCallback(
    async (item: MachineItem, change: TriageAction) => {
      const client = clientOf(item)
      const ref = { key: item.key, projectId: item.projectId, fingerprint: item.fingerprint }
      if (change.action === "dismiss") await client.attention.dismiss.mutate(ref)
      else if (change.action === "snooze") {
        await client.attention.snooze.mutate({ ...ref, until: change.until })
      } else await client.attention.restore.mutate({ key: item.key })
      await refetchOf(item)
    },
    [clientOf, refetchOf],
  )
  const approveSignal = useCallback(
    async (item: MachineItem) => {
      if (!item.signal) return
      await clientOf(item).attention.signals.approve.mutate({
        projectId: item.projectId,
        name: item.signal.name,
        command: item.signal.command,
      })
      await refetchOf(item)
    },
    [clientOf, refetchOf],
  )

  return { items, sources, triage, approveSignal }
}

const PendingCountContext = createContext(0)
const WaitingAgentsContext = createContext<readonly WaitingAgent[]>([])

/** Share the inbox's untriaged permissions and questions across every machine. */
export function useWaitingAgents(): readonly WaitingAgent[] {
  return useContext(WaitingAgentsContext)
}

/** Share one poll per machine across the inbox, Lab and the two indicators. */
export function AttentionProvider({ children }: { children: ReactNode }) {
  const attention = useAttentionQueries(ATTENTION_REFRESH_MS)
  const count = attention.items.filter((item) => item.triage === null).length
  useEffect(() => {
    window.piLab?.appIcon?.setBadgeCount(count)
  }, [count])

  const waiting = attention.items.filter(isWaitingAgent)
  return (
    <PendingCountContext.Provider value={count}>
      <WaitingAgentsContext.Provider value={waiting}>{children}</WaitingAgentsContext.Provider>
    </PendingCountContext.Provider>
  )
}

/** Refresh on opening the inbox or Lab. The shell already polls the same query cache. */
export function useAttentionItems() {
  return useAttentionQueries(false)
}

/** Count pending items across every project, independent of the view's filters. */
export function usePendingActionCount(): number {
  return useContext(PendingCountContext)
}
