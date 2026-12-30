import { execFileSync } from "node:child_process"
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { rm } from "node:fs/promises"
import { join } from "node:path"
import { afterAll, beforeAll, expect, it } from "vitest"
import { buildBundle, buildLinuxBundle, tempDir } from "./bundleFixture"

/**
 * The Linux x64 server bundle, built on this machine from the same `out/` as
 * the macOS one. This checks what the archive holds; it does not run it.
 */

let root: string

beforeAll(async () => {
  root = await tempDir("pi-lab-linux-bundle-")
})

afterAll(async () => {
  await rm(root, { recursive: true, force: true })
})

/** Every file under `dir`, as paths relative to it. */
function filesUnder(dir: string): string[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name).slice(dir.length + 1))
}

it("holds Linux x64 programs only, and leaves the host's bundle in place", () => {
  const host = buildBundle("0.0.1-linuxtest", root)
  const linux = buildLinuxBundle("0.0.1-linuxtest", root)
  const name = "pi-lab-server-0.0.1-linuxtest-linux-x64"
  expect(linux.tarball).toBe(join(root, `${name}.tar.gz`))
  // Same code, so the app can compare builds across systems.
  expect(linux.build).toBe(host.build)

  execFileSync("/usr/bin/tar", ["-xzf", linux.tarball, "-C", root])
  const bundle = join(root, name)
  expect(JSON.parse(readFileSync(join(bundle, "bundle.json"), "utf8"))).toEqual({
    version: "0.0.1-linuxtest",
    build: linux.build,
    platform: "linux",
    arch: "x64",
  })

  const elf: string[] = []
  const other: string[] = []
  for (const file of filesUnder(bundle)) {
    const head = readFileSync(join(bundle, file)).subarray(0, 20)
    const magic = head.subarray(0, 4).toString("hex")
    // ELF, 64-bit, machine 62 (x86-64).
    if (magic === "7f454c46" && head[4] === 2 && head[18] === 62) elf.push(file)
    // Mach-O (64-bit, fat), other ELF, Windows PE.
    else if (/^(cffaedfe|cafebabe|7f454c46|4d5a)/.test(magic)) other.push(file)
  }
  expect(other).toEqual([])
  expect(elf.sort()).toEqual([
    "app/node_modules/@pi-lab/pty-termios/build/Release/pty_termios.node",
    "app/node_modules/better-sqlite3/prebuilds/linux-x64.node",
    "app/node_modules/node-pty/prebuilds/linux-x64/pty.node",
    "node/bin/node",
  ])

  const release = join(__dirname, "..", "..", "apps", "desktop", "release", "server")
  expect(existsSync(join(release, host.tarball.split("/").at(-1) ?? ""))).toBe(true)
})
