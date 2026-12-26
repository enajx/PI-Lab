import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react"
import { type LiveAgentStatus, needsAgentInput } from "../../../shared/agentStatus"
import { MachineScope, useMachineScope } from "../../machines/machines"
import { useTRPCClient } from "../../trpc/react"
import { deriveProjectStates, type ProjectState } from "./index/utils/deriveProjectState"

type ProjectActivityStates = ReadonlyMap<string, ProjectState>
interface AgentStatusSnapshot {
  data: LiveAgentStatus[] | undefined
  error: Error | null
  unreadWaiting: ReadonlySet<string>
}
const ProjectActivityContext = createContext<ProjectActivityStates>(new Map())
const EMPTY_STATUS: AgentStatusSnapshot = {
  data: undefined,
  error: null,
  unreadWaiting: new Set(),
}
const AgentStatusContext = createContext({
  ...EMPTY_STATUS,
  machineId: undefined as string | undefined,
  acknowledgeWaiting: () => {},
})

/** Remote views read sessions from the same server as their projects. Local views reuse the shell subscription. */
export function ProjectMachineScope({
  machineId,
  children,
}: {
  machineId: string | null
  children: ReactNode
}) {
  if (machineId === null) return children
  return (
    <MachineScope key={machineId} machineId={machineId}>
      <ProjectActivityProvider>{children}</ProjectActivityProvider>
    </MachineScope>
  )
}

/** Share one changed-state subscription across shell indicators and the title bar. */
export function ProjectActivityProvider({ children }: { children: ReactNode }) {
  const client = useTRPCClient()
  const machineId = useMachineScope()?.machineId
  const [snapshot, setSnapshot] = useState(EMPTY_STATUS)
  const acknowledgeWaiting = useCallback(() => {
    setSnapshot((previous) =>
      previous.unreadWaiting.size === 0 ? previous : { ...previous, unreadWaiting: new Set() },
    )
  }, [])
  useEffect(() => {
    const subscription = client.sessions.onStatus.subscribe(undefined, {
      onData: (data) =>
        setSnapshot((previous) => {
          const alreadyWaiting = new Set(
            previous.data?.filter(needsAgentInput).map((session) => session.sessionId),
          )
          const unreadWaiting = new Set<string>()
          // The first snapshot describes existing sessions. Only later transitions need attention.
          if (previous.data) {
            for (const session of data) {
              if (
                needsAgentInput(session) &&
                (!alreadyWaiting.has(session.sessionId) ||
                  previous.unreadWaiting.has(session.sessionId))
              ) {
                unreadWaiting.add(session.sessionId)
              }
            }
          }
          return { data, error: null, unreadWaiting }
        }),
      onError: (error) => setSnapshot((previous) => ({ ...previous, error })),
    })
    return () => subscription.unsubscribe()
  }, [client])
  const states = useMemo(() => deriveProjectStates(snapshot.data ?? []), [snapshot.data])
  return (
    <AgentStatusContext.Provider value={{ ...snapshot, machineId, acknowledgeWaiting }}>
      <ProjectActivityContext.Provider value={states}>{children}</ProjectActivityContext.Provider>
    </AgentStatusContext.Provider>
  )
}

/** Read the shared live-session list and its delivery state. */
export function useAgentStatus() {
  return useContext(AgentStatusContext)
}

/** Read the shared project status, where waiting takes priority over working. */
export function useProjectActivityState(projectId: string): ProjectState {
  return useContext(ProjectActivityContext).get(projectId) ?? "idle"
}

/** Read all project statuses for a list that renders many projects. */
export function useProjectActivityStates(): ProjectActivityStates {
  return useContext(ProjectActivityContext)
}
