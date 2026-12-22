// Integration tests against a real in-process daemon, real PTYs, and a real
// Unix socket. Each test gets an isolated socket under a mkdtemp dir and tears
// the daemon + sessions + socket down in afterEach. Timing is handled by
// polling with a deadline, never fixed sleeps, so the suite stays deterministic.

import { execFileSync, spawnSync } from "node:child_process"
import { existsSync, opendirSync, readlinkSync } from "node:fs"
import { mkdtemp, rm } from "node:fs/promises"
import { connect } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { type AttachResult, DaemonClient } from "./client"
import { DaemonServer } from "./server"

const NODE = process.execPath

let socketDir: string
let socketPath: string
let server: DaemonServer
const clients: DaemonClient[] = []
let reapedIds: string[]
let retainingConnectionsAtReap: number[]
let shutdownRequests: number

/** Inspect the live connections' subscription maps for retained references. */
function connectionSubscriptions(): Map<string, () => void>[] {
  const connections = (
    server as unknown as {
      connections: Set<{ subscriptions: Map<string, () => void> }>
    }
  ).connections
  return Array.from(connections, (connection) => connection.subscriptions)
}

/** Hold a weak reference to a session without adding a production debug API. */
function weakSession(sessionId: string): WeakRef<object> {
  const sessions = (server as unknown as { store: { sessions: Map<string, object> } }).store
    .sessions
  const session = sessions.get(sessionId)
  if (!session) throw new Error(`missing session ${sessionId}`)
  return new WeakRef(session)
}

beforeEach(async () => {
  socketDir = await mkdtemp(join(tmpdir(), "pi-lab-ptyd-"))
  socketPath = join(socketDir, "daemon.sock")
  reapedIds = []
  retainingConnectionsAtReap = []
  shutdownRequests = 0
  server = new DaemonServer({
    socketPath,
    afterShutdownRequest: () => {
      shutdownRequests++
    },
    store: {
      onSessionReaped: (sessionId) => {
        reapedIds.push(sessionId)
        retainingConnectionsAtReap.push(
          connectionSubscriptions().filter((subscriptions) => subscriptions.has(sessionId)).length,
        )
      },
    },
  })
  await server.listen()
})

afterEach(async () => {
  vi.unstubAllEnvs()
  for (const client of clients) client.close()
  clients.length = 0
  await server.close()
  await rm(socketDir, { recursive: true, force: true })
})

/** Connect a fresh client to the test daemon and register it for teardown. */
async function newClient(): Promise<DaemonClient> {
  const client = new DaemonClient(socketPath)
  await client.connect()
  clients.push(client)
  return client
}

/** Poll `predicate` (sync or async) until it returns true or the deadline elapses. */
async function waitFor(
  predicate: () => boolean | Promise<boolean>,
  timeoutMs = 4000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await predicate()) return
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  throw new Error("waitFor timed out")
}

/** The text an attach start shows: the snapshot screen (if any) and the bytes after it. */
function startText(result: AttachResult): string {
  const { start } = result
  return (start.mode === "snapshot" ? start.screen : "") + start.bytes.toString()
}

/** Collect a session's data chunks and exit, draining via the async iterator. */
async function drain(
  client: DaemonClient,
  sessionId: string,
): Promise<{ output: string; exitCode: number | null; signal: number | null }> {
  const chunks: Buffer[] = []
  let exitCode: number | null = null
  let signal: number | null = null
  for await (const event of client.events(sessionId)) {
    if (event.kind === "data") chunks.push(event.bytes)
    else {
      exitCode = event.exitCode
      signal = event.signal
    }
  }
  return { output: Buffer.concat(chunks).toString(), exitCode, signal }
}

describe("spawn + stream + exit", () => {
  test("strips inherited daemon environment and preserves explicit child overrides", async () => {
    vi.stubEnv("ELECTRON_RUN_AS_NODE", "1")
    vi.stubEnv("PI_LAB_SOCKET_PATH", socketPath)
    vi.stubEnv("PI_LAB_USER_SETTING", "kept")
    vi.stubEnv("PI_LAB_CHAT_TOKEN", "outer-token")
    const client = await newClient()
    const args = [
      "-e",
      "process.stdout.write(JSON.stringify({nodeMode:process.env.ELECTRON_RUN_AS_NODE??null,socket:process.env.PI_LAB_SOCKET_PATH??null,chat:process.env.PI_LAB_CHAT_TOKEN??null,user:process.env.PI_LAB_USER_SETTING}))",
    ]
    const inherited = await client.spawn({ command: NODE, args })
    expect(JSON.parse((await drain(client, inherited.id)).output)).toEqual({
      nodeMode: null,
      socket: null,
      chat: null,
      user: "kept",
    })
    const explicit = await client.spawn({
      command: NODE,
      args,
      env: {
        ELECTRON_RUN_AS_NODE: "1",
        PI_LAB_SOCKET_PATH: "requested",
        PI_LAB_CHAT_TOKEN: "inner-token",
      },
    })
    expect(JSON.parse((await drain(client, explicit.id)).output)).toEqual({
      nodeMode: "1",
      socket: "requested",
      chat: "inner-token",
      user: "kept",
    })
  })

  test("drops a stalled reader with a logged reason it reads last, while keeping its session available", async () => {
    const client = await newClient()
    const session = await client.spawn({
      command: NODE,
      args: [
        "-e",
        "process.stdin.once('data',()=>process.stdout.write('x'.repeat(16*1024*1024)));setInterval(()=>{},1000)",
      ],
    })
    await client.detach(session.id)
    const slow = connect(socketPath)
    slow.pause()
    try {
      await new Promise<void>((resolve, reject) => {
        slow.once("connect", resolve)
        slow.once("error", reject)
      })
      slow.write(`${JSON.stringify({ kind: "attach", cid: "slow", sessionId: session.id })}\n`)
      await waitFor(() => connectionSubscriptions().length === 2)
      const warn = vi.spyOn(console, "warn")
      await client.write(session.id, "start\n")
      // Dropped: no more output is queued for it.
      await waitFor(() =>
        connectionSubscriptions().every((subscriptions) => subscriptions.size === 0),
      )
      expect(warn).toHaveBeenCalledWith(
        expect.stringMatching(/^\[pty-daemon\] dropped a client connection: pending output over/),
      )
      warn.mockRestore()
      expect((await client.list()).find(({ id }) => id === session.id)?.alive).toBe(true)
      expect(startText(await client.attach(session.id, null)).length).toBeGreaterThan(0)
      // Reading again, the slow client gets what was queued, then the reason, then the end.
      let received = ""
      slow.setEncoding("utf8")
      slow.on("data", (chunk: string) => {
        received += chunk
      })
      const ended = new Promise<void>((resolve) => slow.once("end", resolve))
      slow.resume()
      await ended
      const last = JSON.parse(received.trimEnd().split("\n").at(-1) ?? "null")
      expect(last).toEqual({ kind: "closing", reason: expect.stringContaining("pending output") })
    } finally {
      slow.destroy()
      await client.kill(session.id)
    }
  })

  test("a trivial command streams its output and exits cleanly", async () => {
    const client = await newClient()
    const session = await client.spawn({
      command: NODE,
      args: ["-e", "process.stdout.write('hello'); process.exit(0)"],
    })
    expect(session.alive).toBe(true)
    expect(session.pid).not.toBeNull()

    const { output, exitCode } = await drain(client, session.id)
    expect(output).toContain("hello")
    expect(exitCode).toBe(0)
  })
})

describe("session reaping", () => {
  test("persistent connections release each reaped session after late attachment", async () => {
    const first = await newClient()
    const second = await newClient()
    const firstExits = new Set<string>()
    const secondExits = new Set<string>()
    first.on("exit", (event) => firstExits.add(event.sessionId))
    second.on("exit", (event) => secondExits.add(event.sessionId))

    for (let cycle = 0; cycle < 2; cycle++) {
      const sessions = await Promise.all(
        Array.from({ length: 3 }, (_, index) =>
          first.spawn({
            command: NODE,
            args: ["-e", `process.stdout.write('FINAL-${cycle}-${index}'); process.exit(0)`],
          }),
        ),
      )
      const ids = sessions.map((session) => session.id)
      await waitFor(() => ids.every((id) => firstExits.has(id)))

      for (const [index, id] of ids.entries()) {
        const attached = await second.attach(id, null)
        expect(attached.session.alive).toBe(false)
        expect(startText(attached)).toContain(`FINAL-${cycle}-${index}`)
        await waitFor(() => secondExits.has(id))
      }
      expect(connectionSubscriptions().map((subscriptions) => subscriptions.size)).toEqual([3, 3])

      await waitFor(() => ids.every((id) => reapedIds.includes(id)), 8_000)
      expect(connectionSubscriptions().map((subscriptions) => subscriptions.size)).toEqual([0, 0])
      expect((await first.list()).some((session) => ids.includes(session.id))).toBe(false)
    }
    expect(retainingConnectionsAtReap).toEqual(Array(6).fill(0))
  }, 20_000)

  test.skipIf(typeof globalThis.gc !== "function")(
    "reaped sessions become collectible while connections stay open",
    async () => {
      const first = await newClient()
      const second = await newClient()
      const references: WeakRef<object>[] = []

      for (let cycle = 0; cycle < 2; cycle++) {
        const sessions = await Promise.all(
          Array.from({ length: 3 }, () =>
            first.spawn({ command: NODE, args: ["-e", "process.exit(0)"] }),
          ),
        )
        const ids = sessions.map((session) => session.id)
        references.push(...ids.map(weakSession))
        await Promise.all(ids.map((id) => second.attach(id, null)))

        await waitFor(() => ids.every((id) => reapedIds.includes(id)), 8_000)
        expect(connectionSubscriptions().map((subscriptions) => subscriptions.size)).toEqual([0, 0])
        await waitFor(() => {
          globalThis.gc?.()
          return references.every((reference) => reference.deref() === undefined)
        })
      }
    },
    20_000,
  )
})

describe("interactive write/echo", () => {
  test("input written to a shell is echoed back", async () => {
    const client = await newClient()
    // `cat` echoes its stdin straight back to stdout in a PTY.
    const session = await client.spawn({ command: "cat", args: [] })

    let output = ""
    client.on("data", (event) => {
      if (event.sessionId === session.id) output += event.bytes.toString()
    })

    await client.write(session.id, "ping\n")
    await waitFor(() => output.includes("ping"))
    expect(output).toContain("ping")

    await client.kill(session.id)
  })
})

describe("reattach contract", () => {
  test("a session survives client disconnect and replays scrollback to a new client", async () => {
    // A long-lived process that prints a marker then echoes stdin (cat) so we
    // can prove both scrollback replay AND resumed live streaming after reattach.
    const first = await newClient()
    const session = await first.spawn({ command: "cat", args: [] })

    let firstOutput = ""
    first.on("data", (event) => {
      if (event.sessionId === session.id) firstOutput += event.bytes.toString()
    })
    await first.write(session.id, "MARKER-123\n")
    await waitFor(() => firstOutput.includes("MARKER-123"))

    // Drop the first client entirely; the daemon must keep the PTY alive.
    first.close()
    clients.splice(clients.indexOf(first), 1)

    // A brand-new client reattaches and must see the session live + scrollback.
    const second = await newClient()
    const sessions = await second.list()
    expect(sessions.some((s) => s.id === session.id && s.alive)).toBe(true)

    const attached = await second.attach(session.id, null)
    expect(attached.session.alive).toBe(true)
    expect(startText(attached)).toContain("MARKER-123")

    // Live streaming resumes too: input written after reattach is echoed back.
    let liveOutput = ""
    second.on("data", (event) => {
      if (event.sessionId === session.id) liveOutput += event.bytes.toString()
    })
    await second.write(session.id, "AFTER-REATTACH\n")
    await waitFor(() => liveOutput.includes("AFTER-REATTACH"))
    expect(liveOutput).toContain("AFTER-REATTACH")

    await second.kill(session.id)
  })
})

describe("resize", () => {
  test("resize updates the pty reported size", async () => {
    const client = await newClient()
    // Print the terminal size on demand: write any line, the script reports cols/rows.
    const session = await client.spawn({
      command: NODE,
      args: [
        "-e",
        "process.stdin.on('data', () => { process.stdout.write('SIZE ' + process.stdout.columns + 'x' + process.stdout.rows + '\\n') })",
      ],
      cols: 80,
      rows: 24,
    })

    let output = ""
    client.on("data", (event) => {
      if (event.sessionId === session.id) output += event.bytes.toString()
    })

    await client.resize(session.id, 120, 40)
    await client.write(session.id, "\n")
    await waitFor(() => output.includes("SIZE"))
    expect(output).toMatch(/SIZE 120x40/)

    await client.kill(session.id)
  })
})

describe("list", () => {
  test("reflects live sessions and drops killed ones", async () => {
    const client = await newClient()
    const a = await client.spawn({ command: "cat", args: [] })
    const b = await client.spawn({ command: "cat", args: [] })

    let listed = await client.list()
    const ids = listed.map((s) => s.id)
    expect(ids).toContain(a.id)
    expect(ids).toContain(b.id)
    expect(listed.every((s) => s.alive)).toBe(true)

    await client.kill(a.id)
    // After kill the session is reported not-alive, then reaped after the grace period.
    await waitFor(async () => {
      listed = await client.list()
      const found = listed.find((s) => s.id === a.id)
      return found === undefined || found.alive === false
    })
    const found = (await client.list()).find((s) => s.id === a.id)
    expect(found === undefined || found.alive === false).toBe(true)

    await client.kill(b.id)
  })
})

test.skipIf(process.platform === "win32")(
  "list reports the foreground process of each shell",
  async () => {
    const client = await newClient()
    const session = await client.spawn({ command: "/bin/sh", args: ["-i"], cwd: socketDir })
    const foreground = async () =>
      (await client.list()).find((entry) => entry.id === session.id)?.foregroundProcess
    // Platforms differ (`bash` for macOS /bin/sh, an argv path on Linux); the job name is what matters.
    expect(typeof (await foreground())).toBe("string")
    await client.write(session.id, "sleep 30\n")
    await waitFor(async () => (await foreground())?.split("/").pop() === "sleep")
    await client.kill(session.id, "SIGKILL")
  },
)

test.skipIf(process.platform === "win32")(
  "a shutdown request stops every session and job, then closes the daemon",
  async () => {
    const client = await newClient()
    const shell = await client.spawn({ command: "/bin/sh", args: ["-i"], cwd: socketDir })
    const job = await client.startProcess({
      command: NODE,
      args: ["-e", "console.log(process.pid); setInterval(() => {}, 1000)"],
      cwd: socketDir,
      env: {},
      metadata: {},
    })
    let jobPid = 0
    await waitFor(async () => {
      jobPid = Number((await client.attachProcess(job.id)).stdout.trim())
      return jobPid > 0
    })
    expect(shell.pid).toBeGreaterThan(0)
    expect(await client.shutdown()).toEqual({ pid: process.pid })
    await waitFor(() => shutdownRequests === 1)
    expect(() => process.kill(shell.pid as number, 0)).toThrow(/ESRCH/)
    expect(() => process.kill(jobPid, 0)).toThrow(/ESRCH/)
    const probe = new DaemonClient(socketPath)
    await expect(probe.connect()).rejects.toThrow()
  },
)

describe("listen", () => {
  test("a second daemon refuses a socket a live daemon listens on, and takes over a stale socket file", async () => {
    const live = await newClient()
    const session = await live.spawn({ command: "/bin/cat", args: [] })
    const second = new DaemonServer({ socketPath })
    await expect(second.listen()).rejects.toThrow(/already listens/)
    // The first daemon keeps its socket and its session.
    const after = await newClient()
    expect((await after.list()).map((entry) => entry.id)).toEqual([session.id])
    await live.kill(session.id, "SIGKILL")

    // A daemon that was killed leaves its socket file behind with nothing listening on it.
    const stalePath = join(socketDir, "stale.sock")
    const crashed = spawnSync(NODE, [
      "-e",
      `require('node:net').createServer().listen(${JSON.stringify(stalePath)}, () => process.kill(process.pid, 'SIGKILL'))`,
    ])
    expect(crashed.signal).toBe("SIGKILL")
    expect(existsSync(stalePath)).toBe(true)
    const replacement = new DaemonServer({ socketPath: stalePath })
    await replacement.listen()
    try {
      const client = new DaemonClient(stalePath)
      await client.connect()
      clients.push(client)
      expect(await client.list()).toEqual([])
    } finally {
      await replacement.close()
    }
  })
})

describe("kill", () => {
  test("ends a session and emits an exit event", async () => {
    const client = await newClient()
    const session = await client.spawn({
      command: NODE,
      args: ["-e", "setInterval(() => {}, 1000)"],
    })

    let exited = false
    client.on("exit", (event) => {
      if (event.sessionId === session.id) exited = true
    })

    await client.kill(session.id)
    await waitFor(() => exited)
    expect(exited).toBe(true)
  })
})

test.skipIf(process.platform === "win32")(
  "default kill ends an interactive shell that ignores SIGTERM",
  async () => {
    const client = await newClient()
    const session = await client.spawn({ command: "/bin/sh", args: ["-i"], cwd: socketDir })
    await client.write(session.id, "printf 'SHELL_READY\\n'\n")
    await waitFor(async () =>
      startText(await client.attach(session.id, null)).includes("SHELL_READY\r\n"),
    )
    expect(session.pid).toBeGreaterThan(0)
    await client.kill(session.id)
    await waitFor(
      async () => !(await client.list()).find((entry) => entry.id === session.id)?.alive,
    )
    expect(() => process.kill(session.pid as number, 0)).toThrow(/ESRCH/)
  },
)

/**
 * Count this process's PTY master fds (`/dev/ptmx`) and, on macOS, kqueue fds;
 * node-pty 1.1.0 leaked one of each per spawn on macOS.
 */
function ptyFdCount(): number {
  if (process.platform === "linux") {
    // The listing includes the fd of the open directory itself, so read every link
    // before closing it (readdirSync closes it first and its readlink would throw).
    const dir = opendirSync("/proc/self/fd")
    let count = 0
    for (let entry = dir.readSync(); entry !== null; entry = dir.readSync()) {
      if (readlinkSync(`/proc/self/fd/${entry.name}`, { encoding: "utf8" }) === "/dev/ptmx") count++
    }
    dir.closeSync()
    return count
  }
  const lsof = execFileSync("lsof", ["-p", String(process.pid)], { encoding: "utf8" })
  return lsof.split("\n").filter((line) => line.includes("/dev/ptmx") || line.includes(" KQUEUE "))
    .length
}

describe("fd hygiene", () => {
  test.skipIf(process.platform === "win32")(
    "spawning and closing many sessions returns the open PTY fd count to its start value",
    async () => {
      const client = await newClient()
      const exited = new Set<string>()
      client.on("exit", (event) => exited.add(event.sessionId))
      const start = ptyFdCount()
      for (let cycle = 0; cycle < 40; cycle++) {
        // Half the sessions exit on their own, half are killed by the client.
        const session =
          cycle % 2 === 0
            ? await client.spawn({ command: "/bin/sh", args: ["-c", "exit 0"] })
            : await client.spawn({ command: "/bin/sleep", args: ["100"] })
        await client.attach(session.id, null)
        if (cycle % 2 === 1) await client.kill(session.id)
        await waitFor(() => exited.has(session.id), 10_000)
      }
      // Give closes a moment to land, then report the real count on failure. Not
      // exact equality: PTYs of earlier tests in this file may still be closing.
      const deadline = Date.now() + 10_000
      while (ptyFdCount() > start && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 50))
      }
      expect(ptyFdCount()).toBeLessThanOrEqual(start)
    },
    120_000,
  )
})

describe("error handling", () => {
  test("attaching to an unknown session yields a DaemonError", async () => {
    const client = await newClient()
    await expect(client.attach("does-not-exist", null)).rejects.toMatchObject({
      name: "DaemonError",
      code: "unknown-session",
    })
  })
})

test("killing an agent PTY also stops its subprocess group", async () => {
  const client = await newClient()
  const session = await client.spawn({
    command: NODE,
    args: [
      "-e",
      "const {spawn}=require('node:child_process');const child=spawn(process.execPath,['-e',\"process.on('SIGHUP',()=>{});console.log('READY');setInterval(()=>{},100)\"],{stdio:'inherit'});child.once('spawn',()=>console.log('CHILD:'+child.pid));setInterval(()=>{},100)",
    ],
    cwd: socketDir,
  })
  let descendant = 0
  await waitFor(async () => {
    const text = startText(await client.attach(session.id, null))
    descendant = Number(text.match(/CHILD:(\d+)/)?.[1] ?? 0)
    return descendant > 0 && text.includes("READY")
  })
  try {
    process.kill(descendant, 0)
    await client.kill(session.id, "SIGKILL")
    await waitFor(() => {
      try {
        process.kill(descendant, 0)
        return false
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error
        return true
      }
    }, 1000)
  } finally {
    try {
      process.kill(descendant, "SIGKILL")
    } catch (error) {
      expect((error as NodeJS.ErrnoException).code).toBe("ESRCH")
    }
  }
})

describe.skipIf(process.platform === "win32")("ECHO and ICANON flags", () => {
  /** Attach and record data and echo events in order, with the output text so far. */
  async function watch(
    client: DaemonClient,
    sessionId: string,
  ): Promise<{ result: AttachResult; events: string[]; text: () => string; end: () => number }> {
    const events: string[] = []
    const chunks: Buffer[] = []
    let end = 0
    client.on("data", (event) => {
      if (event.sessionId !== sessionId) return
      chunks.push(event.bytes)
      end = event.offset + event.bytes.length
      events.push(`data@${event.offset}`)
    })
    client.on("echo", (event) => {
      if (event.sessionId === sessionId)
        events.push(`echo ${event.input.echo} icanon ${event.input.icanon}@${event.offset}`)
    })
    const result = await client.attach(sessionId, null)
    if (end === 0) end = result.start.offset + result.start.bytes.length
    return {
      result,
      events,
      text: () => startText(result) + Buffer.concat(chunks).toString("utf8"),
      end: () => end,
    }
  }

  test("stty -echo before a prompt: echo off is sent at the prompt's offset, before its output; stty echo after the answer turns it on after the next output", async () => {
    const client = await newClient()
    const session = await client.spawn({
      command: "/bin/sh",
      args: [
        "-c",
        "sleep 0.5; stty -echo; printf 'Password:'; read -r x; stty echo; printf 'done'; sleep 5",
      ],
    })
    const seen = await watch(client, session.id)
    await waitFor(() => seen.text().includes("Password:"), 10_000)
    const prompt = seen.events.findIndex((event) => event.startsWith("echo false icanon true"))
    expect(prompt).toBeGreaterThanOrEqual(0)
    // The off event comes right before the chunk that holds the prompt, at its start.
    const offAt = Number(seen.events[prompt]?.split("@")[1])
    expect(seen.events[prompt + 1]).toBe(`data@${offAt}`)
    await client.write(session.id, "secret\r")
    await waitFor(() => seen.text().includes("done"), 10_000)
    await waitFor(() => seen.events.some((event) => event.startsWith("echo true")), 5_000)
    expect(seen.text()).not.toContain("secret")
    const on = seen.events.find((event) => event.startsWith("echo true")) as string
    expect(Number(on.split("@")[1])).toBe(seen.end())
  })

  test("read -s turns echo off without printing: the next key's write reads the flag and sends it at the current offset", async () => {
    const client = await newClient()
    const session = await client.spawn({
      command: "/bin/bash",
      args: [
        "--noprofile",
        "--norc",
        "-c",
        "printf ready; sleep 1; read -s -r x; printf got; sleep 5",
      ],
    })
    const seen = await watch(client, session.id)
    expect(seen.result.input).toEqual({ echo: true, icanon: true })
    await waitFor(() => seen.text().includes("ready"), 10_000)
    // Give bash time to enter `read -s` (it changes termios without output).
    await new Promise((resolve) => setTimeout(resolve, 1500))
    await client.write(session.id, "z")
    await waitFor(() => seen.events.some((event) => event.startsWith("echo false")), 5_000)
    const off = seen.events.find((event) => event.startsWith("echo false")) as string
    expect(Number(off.split("@")[1])).toBe(seen.end())
    // A new attach starts with the flag off.
    expect((await (await newClient()).attach(session.id, null)).input).toEqual({
      echo: false,
      icanon: true,
    })
    await client.write(session.id, "\r")
    await waitFor(() => seen.events.some((event) => event.startsWith("echo true")), 10_000)
    expect(seen.text()).not.toContain("z")
  })

  test("a shell's line editor turns ECHO and ICANON off (not hidden input): the change is sent after the output read with it", async () => {
    const client = await newClient()
    const session = await client.spawn({
      command: "/bin/bash",
      args: ["--noprofile", "--norc", "-i"],
      env: { PS1: "PROMPT$ " },
    })
    const seen = await watch(client, session.id)
    await waitFor(() => seen.text().includes("PROMPT$ "), 10_000)
    await client.write(session.id, "x")
    await waitFor(
      async () =>
        JSON.stringify((await (await newClient()).attach(session.id, null)).input) ===
        JSON.stringify({ echo: false, icanon: false }),
      5_000,
    )
    const change = seen.events.find((event) => event.startsWith("echo false icanon false"))
    if (change !== undefined) {
      // Never placed before a chunk: it follows the output it was read with.
      const at = seen.events.indexOf(change)
      const offset = Number(change.split("@")[1])
      const previous = seen.events.slice(0, at).filter((event) => event.startsWith("data@"))
      expect(previous.length).toBeGreaterThan(0)
      expect(Number(previous.at(-1)?.split("@")[1])).toBeLessThan(offset)
    }
  })
})
