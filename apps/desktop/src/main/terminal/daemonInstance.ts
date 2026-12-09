import { existsSync, statSync } from "node:fs"
import { isDaemonListening } from "./supervisor"

/**
 * One running PTY daemon, as an opaque string: its socket path, the inode of
 * the socket file and the file's birth and change times in nanoseconds. A
 * daemon of the same build started later on the same socket (after a crash or
 * a reboot) binds a new file; Linux often gives the new file the freed inode,
 * so the times tell the two apart too, the way T3 Code and Paseo pair a pid
 * with its start time and the boot. Null when no socket file is there.
 */
export function daemonInstance(socketPath: string): string | null {
  if (!existsSync(socketPath)) return null
  const stat = statSync(socketPath, { bigint: true })
  return `${socketPath}#${stat.ino}:${stat.birthtimeNs}:${stat.mtimeNs}`
}

/** True while the daemon `instance` names still runs: same socket file, and it listens. */
export async function daemonInstanceRunning(instance: string): Promise<boolean> {
  const at = instance.lastIndexOf("#")
  const socketPath = instance.slice(0, at)
  if (daemonInstance(socketPath) !== instance) return false
  return isDaemonListening(socketPath)
}
