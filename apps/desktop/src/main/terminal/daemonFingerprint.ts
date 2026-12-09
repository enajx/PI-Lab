import { createHash } from "node:crypto"
import { readFileSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { dirname, join } from "node:path"

/**
 * A fingerprint of the PTY daemon's code. The desktop build writes it to
 * `out/pty-daemon/fingerprint.txt`, beside the daemon bundle. The daemon reads
 * its own copy at start and reports it; the server and the app read theirs to
 * tell whether a running daemon runs the code this build would start. Same
 * daemon code: same fingerprint, even when the rest of the app changed.
 */
export const DAEMON_FINGERPRINT_FILE = "fingerprint.txt"

/** pty-termios stays at version 0.0.0, so its native source counts instead of its version. */
const PTY_TERMIOS = "@pi-lab/pty-termios"
const PTY_TERMIOS_SOURCES = ["binding.gyp", "index.cjs", "src/termios.c"]

/** One thing the daemon loads besides its bundle, by name. */
export interface FingerprintInput {
  name: string
  content: string | Buffer
}

/** The first 16 hex digits of the SHA-256 of the bundle and the named inputs, in order. */
export function daemonFingerprint(bundle: Buffer, inputs: FingerprintInput[]): string {
  const hash = createHash("sha256").update(bundle)
  for (const input of inputs) hash.update(`\0${input.name}\0`).update(input.content)
  return hash.digest("hex").slice(0, 16)
}

/** The package a bare import names: `@scope/name/sub` is `@scope/name`, `name/sub` is `name`. */
function packageName(specifier: string): string {
  const parts = specifier.split("/")
  return (specifier.startsWith("@") ? parts.slice(0, 2) : parts.slice(0, 1)).join("/")
}

/**
 * Build time: write the fingerprint of the daemon bundle in `outDir` (`index.js`).
 * `externals` are the bundle's imports left to load from disk at run time (from the
 * Rollup output); each package among them counts by its version, as resolved from
 * the bundle, so a native module pin change (node-pty) changes the fingerprint.
 * Returns the fingerprint.
 */
export function writeDaemonFingerprint(outDir: string, externals: string[]): string {
  const entry = join(outDir, "index.js")
  const resolve = createRequire(entry).resolve
  const packages = [
    ...new Set(externals.filter((id) => !id.startsWith("node:")).map(packageName)),
  ].sort()
  const inputs: FingerprintInput[] = packages.map((name) => {
    const manifest = JSON.parse(readFileSync(resolve(`${name}/package.json`), "utf8")) as {
      version: string
    }
    return { name, content: manifest.version }
  })
  if (packages.includes(PTY_TERMIOS)) {
    const termiosDir = dirname(resolve(`${PTY_TERMIOS}/package.json`))
    for (const file of PTY_TERMIOS_SOURCES) {
      inputs.push({ name: `${PTY_TERMIOS}/${file}`, content: readFileSync(join(termiosDir, file)) })
    }
  }
  const fingerprint = daemonFingerprint(readFileSync(entry), inputs)
  writeFileSync(join(outDir, DAEMON_FINGERPRINT_FILE), `${fingerprint}\n`)
  return fingerprint
}

/**
 * The fingerprint of the daemon code in `daemonDir` (the folder of the daemon
 * bundle). Throws when the build did not write one. Test mode only:
 * `PI_LAB_TEST_DAEMON_FINGERPRINT` replaces it, so an E2E run can stand in for a
 * build whose daemon code changed.
 */
export function readDaemonFingerprint(daemonDir: string): string {
  return (
    testFingerprintOverride() ??
    readFileSync(join(daemonDir, DAEMON_FINGERPRINT_FILE), "utf8").trim()
  )
}

/** `PI_LAB_TEST_DAEMON_FINGERPRINT` in test mode, else undefined. */
export function testFingerprintOverride(): string | undefined {
  const override =
    process.env.PI_LAB_TEST_MODE === "1"
      ? process.env.PI_LAB_TEST_DAEMON_FINGERPRINT?.trim()
      : undefined
  return override ? override : undefined
}
