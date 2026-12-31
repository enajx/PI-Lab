import type { ExperimentItem } from "./experimentPanel"

const AGENT_NAME = "(?:claude(?:[\\s-]code)?|codex|gemini|opencode|copilot|cursor|agent)"

/** Coding agents that an index can name beside, or instead of, the machine. */
const AGENT = new RegExp(
  `^(?:local\\s+)?${AGENT_NAME}(?![\\w-])(?:\\s+(?:agent|cli|session))?\\s*(?:(?:on|via|at)\\s+|[@:]\\s*)?`,
  "i",
)

/** An agent on this computer, written as "Local (codex)" or "Codex local". */
const LOCAL_AGENT = new RegExp(`^(?:local\\s*\\(${AGENT_NAME}\\)|${AGENT_NAME}\\s+local)$`, "i")

/** One place named in the index's server text. `text` keeps its job number. */
export interface MachinePart {
  machine: string
  text: string
}

/** The machines named in the index's server text, in order, without the agents that launched the runs. */
export function machineParts(server: string): MachinePart[] {
  return server
    .replaceAll("`", "")
    .split(/(?:[,;+&]|\s\/\s|\band\b)(?![^()]*\))/i)
    .map((part) => {
      const named = part.trim()
      const text = LOCAL_AGENT.test(named) ? "" : named.replace(AGENT, "")
      const machine = text
        .replace(/\([^()]*\)?/g, " ")
        .replace(/\bjobs?\b.*$/i, "")
        .replace(/\s+/g, " ")
        .trim()
      return { machine, text }
    })
    .filter(({ machine }) => machine !== "")
}

/** The first machine named in `server`, or "" when it names only an agent. */
export function machineOf(server: string): string {
  return machineParts(server)[0]?.machine ?? ""
}

/**
 * Where the experiment ran. The index has the name the user gave the machine, while a run
 * records its hostname, which can be a cluster node. The run only chooses between several.
 */
export function experimentMachine(item: {
  server: string
  runs: readonly { server: string }[]
}): string {
  const named = machineParts(item.server).map((part) => part.machine)
  const recorded = machineOf(item.runs[0]?.server ?? "")
  return named.find((machine) => machine === recorded) ?? named[0] ?? recorded
}

/** Statuses that say what a run is doing. Run records can hold other words, such as MANUAL. */
const RUN_STATES = new Set([
  "RUNNING",
  "PENDING",
  "QUEUED",
  "COMPLETED",
  "COMPLETING",
  "CONFIGURING",
  "FAILED",
  "ABORTED",
  "STALLED",
  "SUSPENDED",
  "CANCELLED",
  "TIMEOUT",
  "OUT_OF_MEMORY",
  "NODE_FAIL",
  "PREEMPTED",
  "BOOT_FAIL",
  "DEADLINE",
])

/** The one status to show: what was seen of the runs, else the index's. */
export function experimentStatus(item: Pick<ExperimentItem, "observedStatus" | "status">): string {
  const seen = item.observedStatus ?? ""
  return !item.status || RUN_STATES.has(seen.toUpperCase()) ? seen || item.status : item.status
}

/** True while the experiment runs or waits to run, so it cannot be started again. */
export function isActiveStatus(status: string): boolean {
  return ["RUNNING", "PENDING", "QUEUED", "CONFIGURING", "COMPLETING"].includes(
    status.toUpperCase(),
  )
}

/** True when the experiment stopped, with or without success. */
export function isEndedStatus(status: string): boolean {
  const known = status.toUpperCase()
  return (
    RUN_STATES.has(known) && !isActiveStatus(known) && !["STALLED", "SUSPENDED"].includes(known)
  )
}
