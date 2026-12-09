import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, expect, test } from "vitest"
import { DAEMON_FINGERPRINT_FILE, writeDaemonFingerprint } from "./daemonFingerprint"

const dirs: string[] = []

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

/** Write `content` to `path`, creating its folder. */
function put(path: string, content: string): void {
  mkdirSync(join(path, ".."), { recursive: true })
  writeFileSync(path, content)
}

test("the fingerprint changes with the bundle, a loaded package's version or the pty-termios source, and only then", () => {
  // A synthetic app: out/pty-daemon/index.js and the packages it loads from node_modules.
  const root = mkdtempSync(join(tmpdir(), "pi-lab-daemon-fingerprint-"))
  dirs.push(root)
  const outDir = join(root, "out", "pty-daemon")
  const modules = join(root, "node_modules")
  put(join(outDir, "index.js"), "export const daemon = 1\n")
  put(join(modules, "node-pty", "package.json"), '{"name":"node-pty","version":"1.2.0"}')
  const termios = join(modules, "@pi-lab", "pty-termios")
  put(join(termios, "package.json"), '{"name":"@pi-lab/pty-termios","version":"0.0.0"}')
  put(join(termios, "binding.gyp"), "{}")
  put(join(termios, "index.cjs"), "module.exports = {}")
  put(join(termios, "src", "termios.c"), "int x = 1;")
  const externals = ["node:fs", "node-pty", "@pi-lab/pty-termios"]

  const first = writeDaemonFingerprint(outDir, externals)
  expect(readFileSync(join(outDir, DAEMON_FINGERPRINT_FILE), "utf8")).toBe(`${first}\n`)
  expect(first).toMatch(/^[0-9a-f]{16}$/)
  expect(writeDaemonFingerprint(outDir, externals)).toBe(first)

  put(join(modules, "node-pty", "package.json"), '{"name":"node-pty","version":"1.2.1"}')
  const pinChanged = writeDaemonFingerprint(outDir, externals)
  expect(pinChanged).not.toBe(first)

  put(join(termios, "src", "termios.c"), "int x = 2;")
  const termiosChanged = writeDaemonFingerprint(outDir, externals)
  expect(termiosChanged).not.toBe(pinChanged)

  put(join(outDir, "index.js"), "export const daemon = 2\n")
  expect(writeDaemonFingerprint(outDir, externals)).not.toBe(termiosChanged)
})
