import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { afterEach, beforeEach, expect, test } from "vitest"
import { ensureOpencodePlugin } from "../setup/opencodeLaunch"
import { readHookEvent } from "./hookEvents"
import { type HookPayload, HookSpool } from "./hookSpool"

/**
 * PI Lab's OpenCode plugin, loaded from the file PI Lab writes, with a
 * stand-in for OpenCode's plugin context: its event stream gives events in
 * the shapes OpenCode 2.5.1 sends (seen with a real run). No real OpenCode.
 */
let dir: string
const savedHookDir = process.env.PI_LAB_HOOK_DIR

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pl-oc-plugin-"))
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
  if (savedHookDir === undefined) delete process.env.PI_LAB_HOOK_DIR
  else process.env.PI_LAB_HOOK_DIR = savedHookDir
})

const EVENTS = [
  { type: "session.execution.started", data: { sessionID: "ses_a" } },
  {
    type: "permission.asked",
    data: { id: "per_1", sessionID: "ses_a", action: "shell", resources: ["touch c.txt"] },
  },
  { type: "permission.replied", data: { sessionID: "ses_a", requestID: "per_1", reply: "once" } },
  { type: "session.execution.succeeded", data: { sessionID: "ses_a" } },
]

/** Load the plugin file and run it against `events`; the types it asked for are returned. */
async function runPlugin(events: unknown[]): Promise<string[]> {
  const pluginDir = ensureOpencodePlugin(join(dir, "data"))
  const plugin = (
    await import(`${pathToFileURL(join(pluginDir, "index.js")).href}?t=${Date.now()}`)
  ).default as { id: string; setup: (ctx: unknown) => (() => void) | undefined }
  expect(plugin.id).toBe("pi-lab")
  let requested: string[] = []
  let done: () => void = () => {}
  const finished = new Promise<void>((resolve) => {
    done = resolve
  })
  const cleanup = plugin.setup({
    event: {
      subscribe: ({ types }: { types: string[] }) => {
        requested = types
        return (async function* () {
          for (const event of events) yield event
          done()
        })()
      },
    },
  })
  if (cleanup) await finished
  cleanup?.()
  return requested
}

test("the plugin saves OpenCode's state events as hook files, read as working, waiting and done", async () => {
  const hookDir = join(dir, "hooks", "launch-1")
  const spool = new HookSpool(
    join(dir, "hooks"),
    (_session, payload) => seen.push(payload),
    console,
  )
  const seen: HookPayload[] = []
  spool.start()
  mkdirSync(hookDir, { recursive: true })
  writeFileSync(join(hookDir, "session"), "pty-1")
  process.env.PI_LAB_HOOK_DIR = hookDir

  const requested = await runPlugin(EVENTS)
  expect(requested).toContain("session.execution.started")
  expect(requested).toContain("permission.asked")
  spool.scan()
  spool.dispose()

  expect(seen.map((payload) => payload.hook_event_name)).toEqual(EVENTS.map((event) => event.type))
  const facts = seen.map((payload) => readHookEvent("opencode", payload))
  expect(facts.map((fact) => fact.state)).toEqual([
    { state: "working" },
    { state: "waiting", reason: "permission" },
    { state: "working" },
    { state: "done" },
  ])
  expect(facts[0]).toMatchObject({ turnStarted: true, conversationId: "ses_a" })
  expect(facts[1]?.tool).toEqual({ name: "shell", input: { resources: ["touch c.txt"] } })
})

test("without a hook folder the plugin does nothing", async () => {
  delete process.env.PI_LAB_HOOK_DIR
  expect(await runPlugin(EVENTS)).toEqual([])
})

test("OpenCode marks terminal usage limits and omits the provider's response", async () => {
  const seen: HookPayload[] = []
  const spool = new HookSpool(dir, (_session, payload) => seen.push(payload), console)
  const launch = spool.prepare()
  spool.launched(launch.key, "pty-1")
  process.env.PI_LAB_HOOK_DIR = launch.dir
  const failures = [
    { type: "APIError", status: 429 },
    { type: "insufficient_quota" },
    { type: "APIError", status: 503 },
    { type: "APIError", status: 529 },
    { type: "UnknownError" },
  ]
  const requested = await runPlugin(
    failures.map((failure) => ({
      type: "session.execution.failed",
      data: {
        sessionID: "ses_a",
        error: { ...failure, message: "private error text", response: { body: "private body" } },
      },
    })),
  )
  expect(requested).not.toContain("session.step.failed")
  spool.scan()
  expect(JSON.stringify(seen)).not.toContain("private")
  expect(seen.map((payload) => readHookEvent("opencode", payload).usageLimit)).toEqual([
    true,
    true,
    false,
    false,
    false,
  ])
})
