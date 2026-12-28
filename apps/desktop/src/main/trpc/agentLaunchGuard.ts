import { agentLaunchLifecycle } from "../agents/launchLifecycle"

const pendingLaunches = new Map<string, Promise<void>>()

/** Include launch setup before an agent is registered with the activity monitor. */
export function hasPendingAgentLaunch(projectId: string): boolean {
  return pendingLaunches.has(projectId)
}

interface AgentLaunchGuardOptions<T> {
  projectId: string
  launch: () => Promise<T>
}

/** Coordinate workspace selection through registration, independently per project. */
export async function withAgentLaunchGuard<T>(options: AgentLaunchGuardOptions<T>): Promise<T> {
  return agentLaunchLifecycle.run(() => coordinateLaunch(options))
}

/** Hold the project reservation until the launch has registered its session. */
async function coordinateLaunch<T>(options: AgentLaunchGuardOptions<T>): Promise<T> {
  const previous = pendingLaunches.get(options.projectId)
  let complete!: () => void
  const pending = new Promise<void>((resolve) => {
    complete = resolve
  })
  pendingLaunches.set(options.projectId, pending)
  try {
    await previous
    return await options.launch()
  } finally {
    complete()
    if (pendingLaunches.get(options.projectId) === pending)
      pendingLaunches.delete(options.projectId)
  }
}
