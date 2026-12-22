import { mkdtempSync, rmSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type BetterSqlite3 from "better-sqlite3"
import { afterEach, beforeEach, expect, test } from "vitest"
import { ChatBuilder } from "./build"
import {
  createOpencodeTranscriptParser,
  OpencodeTranscript,
  opencodeSessionExists,
} from "./opencodeTranscript"

/**
 * OpenCode's sessions are rows in its SQLite database (2.5.1:
 * `session_v2`, `session_message`, `session_part`). The fixture is a
 * synthetic database with those tables and columns, filled as OpenCode
 * fills them (rows seen in a real 2.5.1 run, texts replaced).
 */
const Database = createRequire(import.meta.url)("better-sqlite3") as typeof BetterSqlite3
let dir: string
let path: string
let db: BetterSqlite3.Database
const SESSION = "ses_test0001"

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pl-oc-tr-"))
  path = join(dir, "opencode.db")
  db = new Database(path)
  db.pragma("journal_mode = WAL")
  db.exec(`
    CREATE TABLE session_v2 (id text PRIMARY KEY, directory text NOT NULL, time_created integer NOT NULL);
    CREATE TABLE session_message (id text PRIMARY KEY, session_id text NOT NULL, type text NOT NULL,
      seq integer NOT NULL, time_created integer NOT NULL, time_updated integer NOT NULL, data text NOT NULL);
    CREATE TABLE session_part (message_id text NOT NULL, session_id text NOT NULL, ordinal integer NOT NULL,
      type text NOT NULL, call_id text, time_created integer NOT NULL, time_updated integer NOT NULL,
      data text NOT NULL, PRIMARY KEY (message_id, ordinal));
  `)
  db.prepare("insert into session_v2 values (?, ?, ?)").run(SESSION, "/repo", 1000)
})

afterEach(() => {
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

function message(id: string, type: string, seq: number, at: number, data: unknown): void {
  db.prepare("insert into session_message values (?, ?, ?, ?, ?, ?, ?)").run(
    id,
    SESSION,
    type,
    seq,
    at,
    at,
    JSON.stringify(data),
  )
}

function part(messageId: string, ordinal: number, at: number, data: Record<string, unknown>): void {
  db.prepare("insert or replace into session_part values (?, ?, ?, ?, ?, ?, ?, ?)").run(
    messageId,
    SESSION,
    ordinal,
    data.type,
    typeof data.id === "string" ? data.id : null,
    at,
    at,
    JSON.stringify(data),
  )
}

const completedAssistant = (at: number, finish: string) => ({
  time: { created: at, completed: at + 500 },
  agent: "build",
  content: [],
  finish,
})

function readAll(transcript: OpencodeTranscript, builder: ChatBuilder): void {
  const parser = createOpencodeTranscriptParser()
  for (const line of transcript.read().lines) builder.add(parser.parseLine(line))
}

test("messages, replies, thinking, tool calls with results and the end of the turn show in order", () => {
  message("m1", "user", 4, 1000, {
    time: { created: 1000 },
    text: "Copy a.txt in upper case",
    files: [],
  })
  message("m2", "assistant", 7, 1100, completedAssistant(1100, "tool-calls"))
  part("m2", 0, 1200, { type: "reasoning", text: "Read it first." })
  part("m2", 1, 1300, {
    type: "tool",
    id: "call_1",
    name: "read",
    state: {
      status: "completed",
      input: { path: "a.txt" },
      content: [{ type: "text", text: "1: hello" }],
    },
  })
  message("m3", "assistant", 17, 1400, completedAssistant(1400, "stop"))
  part("m3", 0, 1450, { type: "text", text: "Done: **HELLO**." })
  message("m4", "idle", 41, 1500, { time: { created: 1500 }, outcome: "succeeded" })

  const builder = new ChatBuilder()
  readAll(new OpencodeTranscript(path, SESSION), builder)
  const items = builder.items([])
  expect(items.map((item) => item.kind)).toEqual(["user", "work", "assistant"])
  expect(items[0]).toMatchObject({ text: "Copy a.txt in upper case", at: 1000 })
  expect(items[2]).toMatchObject({ text: "Done: **HELLO**." })
  const work = items[1]
  if (work?.kind !== "work") throw new Error("no work item")
  expect(work.steps.map((step) => step.kind)).toEqual(["thinking", "tool"])
  expect(work.steps[1]).toMatchObject({ name: "read", result: "1: hello", failed: false })
  expect(builder.pendingTool()).toBeNull()
})

test("a running turn shows its tool call at once and its result and reply when they are written", () => {
  message("m1", "user", 4, 1000, { time: { created: 1000 }, text: "Run it", files: [] })
  message("m2", "assistant", 7, 1100, { time: { created: 1100 }, content: [] })
  part("m2", 0, 1200, { type: "reasoning", text: "I will run it." })
  part("m2", 1, 1300, {
    type: "tool",
    id: "call_1",
    name: "shell",
    state: { status: "running", input: { command: "touch build.log" } },
  })
  const transcript = new OpencodeTranscript(path, SESSION)
  const builder = new ChatBuilder()
  readAll(transcript, builder)
  // Waiting on the shell command: it is the pending tool (what a permission prompt is about).
  expect(builder.pendingTool()).toMatchObject({
    name: "shell",
    input: { command: "touch build.log" },
  })
  expect(transcript.read().lines).toEqual([])

  part("m2", 1, 1300, {
    type: "tool",
    id: "call_1",
    name: "shell",
    state: {
      status: "error",
      input: { command: "touch build.log" },
      content: [{ type: "text", text: "denied" }],
    },
  })
  db.prepare("update session_message set data = ? where id = 'm2'").run(
    JSON.stringify(completedAssistant(1100, "tool-calls")),
  )
  message("m3", "assistant", 17, 1400, completedAssistant(1400, "stop"))
  part("m3", 0, 1450, { type: "text", text: "It was denied." })
  readAll(transcript, builder)
  const items = builder.items([])
  expect(items.at(-1)).toMatchObject({ kind: "assistant", text: "It was denied." })
  const work = items[1]
  if (work?.kind !== "work") throw new Error("no work item")
  expect(work.steps.map((step) => step.kind)).toEqual(["thinking", "tool"])
  expect(work.steps[1]).toMatchObject({ result: "denied", failed: true })
})

test("no database or no such session: nothing to show, and the session is not there to resume", () => {
  expect(new OpencodeTranscript(join(dir, "missing.db"), SESSION).read().lines).toEqual([])
  expect(new OpencodeTranscript(path, "ses_other").read().lines).toEqual([])
  expect(opencodeSessionExists(path, SESSION)).toBe(true)
  expect(opencodeSessionExists(path, "ses_other")).toBe(false)
  expect(opencodeSessionExists(join(dir, "missing.db"), SESSION)).toBe(false)
})

test("a turn left incomplete (interrupted) does not hold back the messages after it", () => {
  message("m1", "user", 4, 1000, { time: { created: 1000 }, text: "Start", files: [] })
  message("m2", "assistant", 7, 1100, { time: { created: 1100 }, content: [] })
  part("m2", 0, 1200, { type: "text", text: "Partial answer" })
  part("m2", 1, 1300, {
    type: "tool",
    id: "call_1",
    name: "shell",
    state: { status: "aborted", input: { command: "sleep 100" } },
  })
  message("m3", "idle", 9, 1400, { time: { created: 1400 }, outcome: "interrupted" })
  message("m4", "user", 10, 1500, { time: { created: 1500 }, text: "Try again", files: [] })
  message("m5", "assistant", 12, 1600, completedAssistant(1600, "stop"))
  part("m5", 0, 1650, { type: "text", text: "Done now." })

  const builder = new ChatBuilder()
  readAll(new OpencodeTranscript(path, SESSION), builder)
  const items = builder.items([])
  expect(items.flatMap((item) => (item.kind === "work" ? [] : [item.text]))).toEqual([
    "Start",
    "Partial answer",
    "Try again",
    "Done now.",
  ])
})

test("OpenCode reads a session title without adding it as a message", () => {
  db.exec("ALTER TABLE session_v2 ADD title text")
  db.prepare("UPDATE session_v2 SET title=? WHERE id=?").run("Release notes", SESSION)
  const transcript = new OpencodeTranscript(path, SESSION)
  expect(transcript.read().lines).toEqual([])
  expect(transcript.title).toBe("Release notes")
})
