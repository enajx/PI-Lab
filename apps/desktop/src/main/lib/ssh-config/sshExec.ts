import { execFile } from "node:child_process"
import { promisify } from "node:util"

const execFileAsync = promisify(execFile)

/** Per-GPU telemetry parsed from one reachable host's `nvidia-smi` snapshot. */
export interface GpuSnapshot {
  /** The card's `nvidia-smi` index (0-based). */
  index: number
  /** Product name, e.g. "NVIDIA A100-SXM4-80GB". */
  name: string
  /** Compute utilization, percent (0–100). */
  utilization: number
  /** Used framebuffer memory, MiB. */
  memUsed: number
  /** Total framebuffer memory, MiB. */
  memTotal: number
}

/** Node counts returned by the Slurm controller, grouped by reported state. */
export interface SlurmSnapshot {
  /** Null when the scheduler query failed, empty when it returned no nodes. */
  nodeStates: { state: string; count: number }[] | null
}

/**
 * Result of probing a machine over the `ssh` CLI. Never throws — an unreachable
 * host, refused connection, or timeout is a normal, expected outcome surfaced as
 * `{ ok: false }` with a human-readable detail, so the router can record
 * reachability on the row and the card can render it.
 *
 * A reachable host reports Slurm node states or its local GPU and CPU usage.
 * The router returns telemetry from this probe and stores only reachability.
 * An ordinary host without `nvidia-smi` yields `gpus: []`.
 */
export interface SshProbeResult {
  ok: boolean
  /** Trimmed reachability output on success, or the error message on failure. */
  detail: string
  /** Per-GPU snapshot; empty when reachable but no `nvidia-smi` / no GPUs. */
  gpus?: GpuSnapshot[]
  /** Overall CPU-busy percentage (0–100) when it could be read, else undefined. */
  cpuUsage?: number
  /** Present when the login host exposes the Slurm client. */
  slurm?: SlurmSnapshot
}

/**
 * Probe one host: reachability **plus** transient GPU / CPU telemetry, in a
 * single ssh invocation. Injected into the cluster router's context as
 * {@link SshExec} so tests can substitute a deterministic fake and never touch
 * the network; this is the live path the app wires in.
 *
 * Uses batch-mode ssh so it fails fast instead of blocking on a password / host-
 * key prompt, with a short connect timeout. Any clean exit is treated as
 * reachable; the telemetry is best-effort on top.
 */
export interface SshConnection {
  host: string
  hostname: string | null
  user: string | null
  port: number | null
}

export type SshExec = (connection: SshConnection) => Promise<SshProbeResult>

/** ssh options that make a probe fail fast rather than hang on a prompt. */
const SSH_PROBE_ARGS = [
  "-o",
  "BatchMode=yes",
  "-o",
  "ConnectTimeout=5",
  "-o",
  "StrictHostKeyChecking=accept-new",
]

/** Hard ceiling so a wedged connection can't keep the probe alive indefinitely. */
const PROBE_TIMEOUT_MS = 12_000

/** Keep recorded detail short — it's a status hint, not a log. */
const MAX_DETAIL_LENGTH = 200

// Sentinel markers fence each section's output so parsing survives login noise
// (MOTD, ~/.bashrc echoes, stray CSV-shaped lines): only text *between* a pair
// of markers is from the command we ran, everything else is ignored.
const UP_START = "__PI_LAB_UP_START__"
const UP_END = "__PI_LAB_UP_END__"
const GPU_START = "__PI_LAB_GPU_START__"
const GPU_END = "__PI_LAB_GPU_END__"
const CPU_START = "__PI_LAB_CPU_START__"
const CPU_END = "__PI_LAB_CPU_END__"
const SLURM_START = "__PI_LAB_SLURM_START__"
const SLURM_END = "__PI_LAB_SLURM_END__"
// With -N each node gets one line per partition. The parser deduplicates names.
const SLURM_NODE_COMMAND = "sinfo -N -h -o '%N|%T'"

/**
 * One remote command run in a fresh login shell: a sentinel-fenced `uptime` (the
 * reachability proof), then Slurm node states or local GPU and CPU usage.
 * Markers keep login-banner output out of telemetry, and failed telemetry
 * commands leave the successful SSH connection recorded as reachable.
 */
const PROBE_COMMAND = [
  `echo ${UP_START}`,
  "uptime",
  `echo ${UP_END}`,
  "if command -v sinfo >/dev/null 2>&1; then",
  `echo ${SLURM_START}`,
  "if command -v timeout >/dev/null 2>&1; then",
  `timeout 5s ${SLURM_NODE_COMMAND}`,
  "else",
  SLURM_NODE_COMMAND,
  `fi && echo ${SLURM_END} || true`,
  "else",
  `echo ${GPU_START}`,
  "nvidia-smi --query-gpu=index,name,utilization.gpu,memory.used,memory.total --format=csv,noheader,nounits 2>/dev/null || true",
  `echo ${GPU_END}`,
  `echo ${CPU_START}`,
  // Sample /proc/stat twice ~200ms apart and report the busy percentage; quietly
  // produce nothing if /proc/stat is absent (e.g. macOS) so the section is empty.
  '(read _ u n s idle1 rest </proc/stat 2>/dev/null && t1=$((u+n+s+idle1)) && sleep 0.2 && read _ u n s idle2 rest </proc/stat && t2=$((u+n+s+idle2)) && dt=$((t2-t1)) && [ "$dt" -gt 0 ] && echo $(( (100*(dt-(idle2-idle1)))/dt ))) 2>/dev/null || true',
  `echo ${CPU_END}`,
  "fi",
].join("\n")

function clampDetail(text: string): string {
  const trimmed = text.trim()
  return trimmed.length > MAX_DETAIL_LENGTH ? `${trimmed.slice(0, MAX_DETAIL_LENGTH)}…` : trimmed
}

/** Extract the text between the last matching pair of sentinels, or "" if absent. */
function fenced(stdout: string, start: string, end: string): string {
  const from = stdout.lastIndexOf(start)
  const to = stdout.lastIndexOf(end)
  if (from < 0 || to <= from) return ""
  return stdout.slice(from + start.length, to)
}

/**
 * Parse the fenced `nvidia-smi` CSV (`index, name, utilization, mem.used,
 * mem.total`, no header / no units). Lines that don't have all five numeric
 * fields are dropped — a partial card is no card rather than a render glitch.
 */
export function parseGpus(block: string): GpuSnapshot[] {
  const snapshots: GpuSnapshot[] = []
  for (const line of block.split("\n")) {
    const cells = line.split(",").map((cell) => cell.trim())
    if (cells.length < 5) continue
    const index = Number(cells[0])
    const utilization = Number(cells[2])
    const memUsed = Number(cells[3])
    const memTotal = Number(cells[4])
    const name = cells[1] ?? ""
    if (
      !name ||
      !Number.isFinite(index) ||
      !Number.isFinite(utilization) ||
      !Number.isFinite(memUsed) ||
      !Number.isFinite(memTotal)
    ) {
      continue
    }
    snapshots.push({ index, name, utilization, memUsed, memTotal })
  }
  return snapshots
}

/**
 * Parse the fenced CPU-busy percentage; undefined when the section is empty
 * (note `Number("")` is `0`, so the empty check must come first) or non-numeric.
 */
function parseCpuUsage(block: string): number | undefined {
  const trimmed = block.trim()
  if (!trimmed) return undefined
  const value = Number(trimmed)
  return Number.isFinite(value) ? value : undefined
}

/** Count each node once, even when it belongs to multiple partitions. */
function parseSlurm(stdout: string): SlurmSnapshot | undefined {
  const start = stdout.lastIndexOf(SLURM_START)
  if (start === -1) return undefined
  const end = stdout.lastIndexOf(SLURM_END)
  if (end < start) return { nodeStates: null }

  const block = fenced(stdout, SLURM_START, SLURM_END).trim()
  if (!block) return { nodeStates: [] }

  const nodes = new Map<string, string>()
  for (const line of block.split("\n")) {
    const [, node, state] = /^([^|\s]+)\s*\|\s*([^|\s]+)$/.exec(line.trim()) ?? []
    if (node && state) nodes.set(node, state)
  }
  if (nodes.size === 0) return { nodeStates: null }

  const counts = new Map<string, number>()
  for (const state of nodes.values()) {
    counts.set(state, (counts.get(state) ?? 0) + 1)
  }
  const nodeStates = [...counts].map(([state, count]) => ({ state, count }))
  nodeStates.sort((a, b) => a.state.localeCompare(b.state))
  return { nodeStates }
}

/** The fenced `uptime` line, trimmed and clamped; falls back to "reachable". */
function reachabilityDetail(stdout: string): string {
  return clampDetail(fenced(stdout, UP_START, UP_END)) || "reachable"
}

/**
 * The live ssh probe: a single
 * `ssh -o BatchMode=yes … <host> '<reachability + sentinel-fenced telemetry>'`.
 * Resolves to a typed result either way; an unreachable host loses the telemetry
 * fields, a reachable one without `nvidia-smi` reports `gpus: []`.
 */
/** Build SSH argv while retaining the alias's configuration and applying stored overrides. */
export function buildSshProbeArgs(connection: SshConnection): string[] {
  const host = connection.host.trim()
  if (!host || host.startsWith("-")) throw new Error("SSH host must not be empty or start with '-'")
  return [
    ...SSH_PROBE_ARGS,
    ...(connection.hostname ? ["-o", `Hostname=${connection.hostname}`] : []),
    ...(connection.user ? ["-l", connection.user] : []),
    ...(connection.port !== null ? ["-p", String(connection.port)] : []),
    "--",
    host,
    PROBE_COMMAND,
  ]
}

export const liveSshExec: SshExec = async (connection) => {
  try {
    const { stdout } = await execFileAsync("ssh", buildSshProbeArgs(connection), {
      timeout: PROBE_TIMEOUT_MS,
      maxBuffer: 4 * 1024 * 1024,
    })
    const slurm = parseSlurm(stdout)
    return {
      ok: true,
      detail: reachabilityDetail(stdout),
      slurm,
      gpus: slurm ? undefined : parseGpus(fenced(stdout, GPU_START, GPU_END)),
      cpuUsage: parseCpuUsage(fenced(stdout, CPU_START, CPU_END)),
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : "ssh probe failed"
    return { ok: false, detail: clampDetail(message) || "unreachable" }
  }
}
