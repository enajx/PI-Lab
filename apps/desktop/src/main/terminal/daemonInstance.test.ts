import { utimesSync } from "node:fs"
import { mkdtemp, rm } from "node:fs/promises"
import { createServer, type Server } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, expect, test } from "vitest"
import { daemonInstance, daemonInstanceRunning } from "./daemonInstance"

let dir = ""
let server: Server | null = null

afterEach(async () => {
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()))
  server = null
  if (dir) await rm(dir, { recursive: true, force: true })
})

async function listen(socketPath: string): Promise<void> {
  server = createServer()
  await new Promise<void>((resolve) => server?.listen(socketPath, resolve))
}

test("a daemon on the same socket whose file has another time is another instance (Linux reuses inodes)", async () => {
  dir = await mkdtemp(join(tmpdir(), "pi-inst-"))
  const socketPath = join(dir, "d.sock")
  await listen(socketPath)
  const instance = daemonInstance(socketPath)
  if (!instance) throw new Error("no instance")
  expect(await daemonInstanceRunning(instance)).toBe(true)
  // Same file and inode, another time: what a replaced daemon with a reused inode looks like.
  const later = new Date(Date.now() + 60_000)
  utimesSync(socketPath, later, later)
  expect(await daemonInstanceRunning(instance)).toBe(false)
})
