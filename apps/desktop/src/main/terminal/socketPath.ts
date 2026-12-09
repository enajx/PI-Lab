import { createHash } from "node:crypto"
import { existsSync, readdirSync } from "node:fs"
import { dirname, join } from "node:path"
import { resolveDataDir } from "@pi-lab/local-db/paths"

/** What a PTY daemon reports about its code. */
export interface DaemonIdentity {
  protocol: number
  /** Null for a daemon built before fingerprints, or run from source. */
  fingerprint: string | null
}

/**
 * The socket of the one daemon of builds before the drain (protocol 5 and
 * older), in the data folder. Such a daemon is adopted as an old one.
 */
export const LEGACY_DAEMON_SOCKET = "pty-daemon.sock"

/** Socket names of daemons from the drain on: `pty-<6 hex digits>.sock`. */
const DAEMON_SOCKET_NAME = /^pty-[0-9a-f]{6}\.sock$/

/**
 * The socket name of the daemon with `identity`, in the socket folder: the
 * first 6 hex digits of the SHA-256 of its protocol and fingerprint. Each
 * build's daemon has its own. No longer than `pty-daemon.sock`, since a Unix
 * socket path is limited to 104 bytes on macOS and test folders are long.
 */
export function daemonSocketName(identity: DaemonIdentity): string {
  const hash = createHash("sha256")
    .update(`${identity.protocol}\0${identity.fingerprint ?? ""}`)
    .digest("hex")
  return `pty-${hash.slice(0, 6)}.sock`
}

/**
 * Where the PTY daemon sockets live: the data folder, so the app's server and
 * detached daemons left by earlier runs agree on them (the basis of adoption).
 * `PI_LAB_SOCKET_PATH` (tests and the smoke harness) moves them to its folder
 * and pins this build's daemon to that socket.
 */
export function resolveDaemonSockets(): { folder: string; pinned: string | null } {
  const override = process.env.PI_LAB_SOCKET_PATH?.trim()
  if (override && override.length > 0) return { folder: dirname(override), pinned: override }
  return { folder: resolveDataDir(), pinned: null }
}

/**
 * Socket files in `folder` that may hold a running daemon: the pinned socket,
 * `own` (this build's daemon's name, when known), the legacy socket and every
 * per-build daemon socket. Only files that exist, except `pinned` and `own`.
 */
export function daemonSocketCandidates(
  folder: string,
  pinned: string | null,
  own: string | null,
): string[] {
  const named = existsSync(folder)
    ? readdirSync(folder)
        .filter((name) => DAEMON_SOCKET_NAME.test(name))
        .sort()
        .map((name) => join(folder, name))
    : []
  const legacy = join(folder, LEGACY_DAEMON_SOCKET)
  const candidates = [
    ...(pinned === null ? [] : [pinned]),
    ...(own === null ? [] : [own]),
    ...(existsSync(legacy) ? [legacy] : []),
    ...named,
  ]
  return [...new Set(candidates)]
}

/**
 * Resolve the bundled daemon entry. electron-vite emits the daemon bundle to
 * `out/pty-daemon/index.js`; the compiled main lives at `out/main/index.js`, so
 * the sibling directory is one level up from `__dirname`.
 */
export function resolveDaemonEntry(): string {
  return join(__dirname, "..", "pty-daemon", "index.js")
}
