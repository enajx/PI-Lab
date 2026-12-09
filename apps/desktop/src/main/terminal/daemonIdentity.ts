import { existsSync } from "node:fs"
import { join } from "node:path"
import { PROTOCOL_VERSION } from "@pi-lab/pty-daemon"
import {
  DAEMON_FINGERPRINT_FILE,
  readDaemonFingerprint,
  testFingerprintOverride,
} from "./daemonFingerprint"
import type { DaemonIdentity } from "./socketPath"

/**
 * The protocol the daemon of this build speaks. Test mode only:
 * `PI_LAB_TEST_DAEMON_PROTOCOL` replaces it, so an E2E run can stand in for a
 * build whose protocol changed (together with `PI_LAB_TEST_DAEMON_FINGERPRINT`,
 * since a real protocol change also changes the daemon code).
 */
export function daemonProtocol(): number {
  const override =
    process.env.PI_LAB_TEST_MODE === "1" ? process.env.PI_LAB_TEST_DAEMON_PROTOCOL?.trim() : ""
  if (!override) return PROTOCOL_VERSION
  const protocol = Number(override)
  if (!Number.isSafeInteger(protocol) || protocol < 1) {
    throw new Error(`PI_LAB_TEST_DAEMON_PROTOCOL must be a positive integer, not ${override}`)
  }
  return protocol
}

/**
 * The identity of the daemon this build starts from `daemonDir` (the folder of
 * the daemon bundle). The fingerprint is null only when the folder has no
 * `fingerprint.txt`, as in unit tests that run from source; the daemon itself
 * refuses to start without it.
 */
export function thisBuildDaemon(daemonDir: string): DaemonIdentity {
  const built =
    testFingerprintOverride() !== undefined || existsSync(join(daemonDir, DAEMON_FINGERPRINT_FILE))
  return {
    protocol: daemonProtocol(),
    fingerprint: built ? readDaemonFingerprint(daemonDir) : null,
  }
}

export function sameDaemon(a: DaemonIdentity, b: DaemonIdentity): boolean {
  return a.protocol === b.protocol && a.fingerprint === b.fingerprint
}

/** "protocol 5, code 1a2b3c4d", for logs. */
export function describeDaemon(identity: DaemonIdentity): string {
  const code =
    identity.fingerprint === null ? "no fingerprint" : `code ${identity.fingerprint.slice(0, 8)}`
  return `protocol ${identity.protocol}, ${code}`
}
