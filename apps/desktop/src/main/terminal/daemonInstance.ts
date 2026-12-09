import { existsSync, statSync } from "node:fs"
import { isDaemonListening } from "./supervisor"

/**
 * One running PTY daemon, as an opaque string: its socket path and the inode
 * of the socket file. A daemon of the same build started later on the same
 * socket (after a crash or a reboot) binds a new file, so the inode tells the
 * two apart, the way T3 Code and Paseo pair a pid with its start time and the
 * boot. Null when no socket file is there.
 */
export function daemonInstance(socketPath: string): string | null {
  if (!existsSync(socketPath)) return null
  return `${socketPath}#${statSync(socketPath).ino}`
}

/** True while the daemon `instance` names still runs: same socket file, and it listens. */
export async function daemonInstanceRunning(instance: string): Promise<boolean> {
  const at = instance.lastIndexOf("#")
  const socketPath = instance.slice(0, at)
  if (daemonInstance(socketPath) !== instance) return false
  return isDaemonListening(socketPath)
}
