import {
  hashKey,
  type QueryClient,
  QueryClientProvider,
  useQueries,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query"
import { createContext, type ReactNode, useContext, useEffect, useMemo } from "react"
import type { DeviceMachineSettings, MachineSummary } from "../../main/machines/machineConnections"
import { desktopIpc, type PiLabTrpcClient } from "../trpc/client"
import { type ConnectionState, useStatusState } from "../trpc/connectionStatus"
import { TRPCProvider, useTRPC, useTRPCClient } from "../trpc/react"
import type { ProjectListItem } from "../trpc/types"
import { closeRemovedMachines, type MachineRuntime, machineRuntime } from "./machineRuntime"

export type { DeviceMachineSettings, MachineSummary }

/** The app's root query cache and tRPC client, inside a {@link MachineScope}; null outside one. */
const DeviceContext = createContext<{ queries: QueryClient; client: PiLabTrpcClient } | null>(null)
const MachineContext = createContext<MachineRuntime | null>(null)

/**
 * Point the tRPC hooks below at one machine's server: `null` is the local
 * server (the app's root providers, nothing changes); a machine id gives its
 * own tRPC client and query cache. Terminals read the scope for their client
 * and connection status. App-wide parts (tray, notifications, updates,
 * settings) stay outside every scope, on the local server.
 */
export function MachineScope({
  machineId,
  children,
}: {
  machineId: string | null
  children: ReactNode
}): ReactNode {
  const device = useContext(DeviceContext)
  const queries = useQueryClient()
  const client = useTRPCClient()
  const current = useMemo(() => ({ queries, client }), [queries, client])
  if (machineId === null) return children
  const runtime = machineRuntime(machineId)
  return (
    <DeviceContext.Provider value={device ?? current}>
      <MachineContext.Provider value={runtime}>
        <QueryClientProvider client={runtime.queryClient}>
          <TRPCProvider trpcClient={runtime.client} queryClient={runtime.queryClient}>
            {children}
          </TRPCProvider>
        </QueryClientProvider>
      </MachineContext.Provider>
    </DeviceContext.Provider>
  )
}

/** Keep desktop IPC queries and invalidations in the device cache even inside a remote view. */
export function DeviceQueries({ children }: { children: ReactNode }): ReactNode {
  const device = useContext(DeviceContext)
  return device ? (
    <QueryClientProvider client={device.queries}>{children}</QueryClientProvider>
  ) : (
    children
  )
}

/** The tRPC client of the app's own server, also inside a remote view. */
export function useDeviceClient(): PiLabTrpcClient {
  const current = useTRPCClient()
  return useContext(DeviceContext)?.client ?? current
}

/** The remote machine the surrounding {@link MachineScope} names, or null for the local server. */
export function useMachineScope(): MachineRuntime | null {
  return useContext(MachineContext)
}

export const MACHINES_QUERY_KEY = ["desktop", "machines", "list"] as const

/**
 * Whether machine UI (machine labels, the machine filter, the Machines group, the New
 * project machine picker, the default machine) shows: only once a machine is
 * added, so a single computer looks as before. The one place this rule lives.
 * A machine added means the multi-machine toggle is on (adding turns it on,
 * Off is refused while one is added), so while the toggle is off no machine
 * UI shows; with the toggle on and no machine, Settings and the title bar offer Add machine.
 */
export function showMachineUi(machines: MachineSummary[]): boolean {
  return machines.length > 0
}

/** The Host names of the SSH config without a PI Lab server that this app knows. */
export function hostsWithoutServer(hosts: string[], machines: MachineSummary[]): string[] {
  return hosts.filter((host) => !machines.some((machine) => machine.sshHost === host))
}

export const DEVICE_SETTINGS_QUERY_KEY = ["desktop", "machines", "deviceSettings"] as const

/** Where the device settings come from: Electron main over IPC; renderer unit tests replace it. */
let readDeviceSettings: () => Promise<DeviceMachineSettings> = () =>
  desktopIpc().desktop.machines.deviceSettings.query()

/** Renderer unit tests (no Electron preload) read the device settings from here instead. */
export function setDeviceSettingsSourceForTests(
  source: () => Promise<DeviceMachineSettings>,
): void {
  readDeviceSettings = source
}

/** This device's "Local server" setting and default machine (null: this Mac), from Electron main. */
export function useDeviceMachineSettings(): DeviceMachineSettings | null {
  const query = useQuery({
    queryKey: DEVICE_SETTINGS_QUERY_KEY,
    queryFn: () => readDeviceSettings(),
  })
  if (query.isError) throw query.error
  return query.data ?? null
}

/** Where the machines list comes from: Electron main over IPC; renderer unit tests replace it. */
let listMachines: () => Promise<MachineSummary[]> = () => desktopIpc().desktop.machines.list.query()

/** Renderer unit tests (no Electron preload) list machines from here instead. */
export function setMachinesSourceForTests(source: () => Promise<MachineSummary[]>): void {
  listMachines = source
}

/**
 * How often the sidebar and Settings > Machines read the machines' state from
 * Electron main (connection errors, update available, update progress).
 */
export const MACHINES_REFRESH_MS = 2_000

/** How often {@link useMachines} reads the list again: a fixed interval, none, or one chosen from the last list. */
export type MachinesRefetch =
  | number
  | false
  | ((machines: MachineSummary[] | undefined) => number | false)

/**
 * Read the list every `intervalMs` only while a machine is added (the sidebar):
 * no IPC round trip every few seconds for a single computer. Adding the first
 * machine invalidates the list, which reads it again and starts the polling.
 */
export function whileMachinesAdded(intervalMs: number): MachinesRefetch {
  return (machines) => (machines !== undefined && machines.length > 0 ? intervalMs : false)
}

/**
 * The machines this app connects to (Electron main, `desktop.machines.list`).
 * Use outside {@link MachineScope} or inside {@link DeviceQueries}: the list lives in the root
 * query cache. Connections of machines that left the list are closed. Only a
 * failed first read throws; a failed later read keeps the last list.
 */
export function useMachines(refetch: MachinesRefetch): MachineSummary[] | null {
  const query = useQuery({
    queryKey: MACHINES_QUERY_KEY,
    queryFn: () => listMachines(),
    refetchInterval:
      typeof refetch === "function" ? (current) => refetch(current.state.data) : refetch,
  })
  const data = query.data
  useEffect(() => {
    if (data) closeRemovedMachines(new Set(data.map((machine) => machine.machineId)))
  }, [data])
  if (query.isError && data === undefined) throw query.error
  return data ?? null
}

/** The connection state of a machine's sockets (the status bar's words). */
export function useMachineState(machineId: string): ConnectionState {
  return useStatusState(machineRuntime(machineId).status)
}

const CACHE_PREFIX = "pi-lab.machineProjects."

function readCachedProjects(machineId: string): ProjectListItem[] | undefined {
  try {
    const text = window.localStorage.getItem(`${CACHE_PREFIX}${machineId}`)
    return text === null ? undefined : (JSON.parse(text) as ProjectListItem[])
  } catch {
    return undefined
  }
}

function writeCachedProjects(machineId: string, projects: ProjectListItem[]): void {
  try {
    window.localStorage.setItem(`${CACHE_PREFIX}${machineId}`, JSON.stringify(projects))
  } catch {
    // The cache only fills the list while the machine is offline after a restart.
  }
}

/** Forget a removed machine's cached project list. */
export function forgetCachedProjects(machineId: string): void {
  window.localStorage.removeItem(`${CACHE_PREFIX}${machineId}`)
}

/** One machine's projects: the last list it gave (cached here). */
export interface MachineProjects {
  machine: MachineSummary
  projects: ProjectListItem[]
  error: string | null
  /** The list is known (read from the machine, or from the cache); false while the first read runs or after it failed with no cache. */
  known: boolean
}

/** The root-cache query key of a machine's project list ({@link useRemoteProjects}). */
export function machineProjectsKey(machineId: string): readonly [string, string] {
  return ["machine-projects", machineId]
}

/**
 * The project lists of the remote machines, from their own servers. The last
 * list each machine gave is kept in localStorage, so a machine that is offline
 * (also after a restart of the app) still shows its projects with their last
 * known data. The list is also kept under `projects.list` in the machine's own
 * query cache, so a change made inside its {@link MachineScope} (a project
 * card's stage, thumbnail or Hide) that invalidates `projects.list` reads the
 * list here again.
 */
export function useRemoteProjects(machines: MachineSummary[]): MachineProjects[] {
  const queryClient = useQueryClient()
  const trpc = useTRPC()
  const listKey = trpc.projects.list.queryKey()
  const listHash = hashKey(listKey)
  const ids = machines.map((machine) => machine.machineId).join("\n")
  // A machine whose calls socket opens again (back online, or its server restarted) is read
  // again, and so is one whose `projects.list` was invalidated in its own cache.
  useEffect(() => {
    const stops = ids
      .split("\n")
      .filter((id) => id !== "")
      .flatMap((machineId) => {
        const runtime = machineRuntime(machineId)
        const refresh = () =>
          void queryClient.invalidateQueries({ queryKey: machineProjectsKey(machineId) })
        return [
          runtime.status.onReopened((name) => {
            if (name === "calls") refresh()
          }),
          runtime.queryClient.getQueryCache().subscribe((event) => {
            if (
              event.type === "updated" &&
              event.action.type === "invalidate" &&
              event.query.queryHash === listHash
            ) {
              refresh()
            }
          }),
        ]
      })
    return () => {
      for (const stop of stops) stop()
    }
  }, [ids, queryClient, listHash])
  const results = useQueries({
    queries: machines.map((machine) => ({
      queryKey: machineProjectsKey(machine.machineId),
      queryFn: async () => {
        const runtime = machineRuntime(machine.machineId)
        const projects = await runtime.queryClient.fetchQuery({
          queryKey: listKey,
          queryFn: () => runtime.client.projects.list.query(),
          staleTime: 0,
          gcTime: Number.POSITIVE_INFINITY,
        })
        writeCachedProjects(machine.machineId, projects)
        return projects
      },
      initialData: () => readCachedProjects(machine.machineId),
      initialDataUpdatedAt: 0,
    })),
  })
  return machines.map((machine, index) => ({
    machine,
    projects: results[index]?.data ?? [],
    error: results[index]?.error?.message ?? null,
    known: results[index]?.data !== undefined,
  }))
}
