import { type IPty, spawn } from "node-pty"
import { afterEach, expect, test } from "vitest"
import { turnOnUtf8 } from "./session"

let pty: IPty | null = null

afterEach(() => {
  pty?.kill()
  pty = null
})

// On a loaded machine the program can write before the daemon turns on IUTF8.
// On macOS a tcsetattr on the PTY master discards that unread output (a quick
// Python run then showed an empty terminal), so IUTF8 must keep it.
test.skipIf(process.platform === "win32")(
  "turning on IUTF8 keeps output the program already wrote",
  async () => {
    const spawned = spawn("/bin/sh", ["-c", "printf 'WRITTEN-BEFORE\\n'; sleep 5"], {
      cols: 80,
      rows: 24,
      cwd: "/",
      env: process.env as Record<string, string>,
      encoding: null,
    })
    pty = spawned
    let output = ""
    spawned.onData((data) => {
      output += (data as unknown as Buffer).toString("utf8")
    })
    // Block this thread so the program writes before IUTF8 is turned on, as under load.
    const until = Date.now() + 500
    while (Date.now() < until) {}
    expect(turnOnUtf8(spawned)).toBeNull()
    await expect.poll(() => output, { timeout: 3_000 }).toContain("WRITTEN-BEFORE")
  },
)
