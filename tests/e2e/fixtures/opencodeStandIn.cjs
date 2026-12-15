// Stand-in for OpenCode in E2E tests. Never the real OpenCode, no provider, no key used.
//
// Usage: node opencodeStandIn.cjs [opencode arguments...]
//
// - `debug paths db` prints $OPENCODE_DB (as OpenCode 2.5.1 does when it is set).
// - Otherwise it runs like OpenCode's TUI: `--session <id>` and `--prompt <text>`;
//   it writes each launch's argv, inline config (OPENCODE_CONFIG_CONTENT) and the
//   provider key variable to $STAND_IN_LOG; it loads the plugins listed in the
//   inline config (PI Lab's state plugin) with a stand-in plugin context whose
//   event stream gives OpenCode-shaped events; it keeps the session in a SQLite
//   database at $OPENCODE_DB with OpenCode's tables (`session_v2`,
//   `session_message`, `session_part`, the columns PI Lab reads); and it draws
//   OpenCode's input box (`┃` lines, status line, `╹▀▀▀` border).
// Messages: "hello" gets a reply after thinking and a read tool call; "ask" asks
// a permission (a `permission.asked` event) that "y" answers; anything else
// gets "Echo: <text>".

const { appendFileSync } = require("node:fs")
const { join } = require("node:path")
const { pathToFileURL } = require("node:url")

const args = process.argv.slice(2)
if (args.join(" ") === "debug paths db") {
  process.stdout.write(`${process.env.OPENCODE_DB}\n`)
  process.exit(0)
}

function argAfter(flag) {
  const index = args.indexOf(flag)
  return index >= 0 ? args[index + 1] : undefined
}

const sessionId = argAfter("--session") ?? `ses_standin${Date.now()}`
const config = JSON.parse(process.env.OPENCODE_CONFIG_CONTENT ?? "{}")
if (process.env.STAND_IN_LOG) {
  appendFileSync(
    process.env.STAND_IN_LOG,
    `${JSON.stringify({ argv: args, config, key: process.env.PI_LAB_PROVIDER_API_KEY ?? null })}\n`,
  )
}

// --- OpenCode's database ------------------------------------------------------

const { DatabaseSync } = require("node:sqlite")
const db = new DatabaseSync(process.env.OPENCODE_DB)
db.exec("PRAGMA journal_mode = WAL")
db.exec(`
  CREATE TABLE IF NOT EXISTS session_v2 (id text PRIMARY KEY, directory text NOT NULL, time_created integer NOT NULL);
  CREATE TABLE IF NOT EXISTS session_message (id text PRIMARY KEY, session_id text NOT NULL, type text NOT NULL,
    seq integer NOT NULL, time_created integer NOT NULL, time_updated integer NOT NULL, data text NOT NULL);
  CREATE TABLE IF NOT EXISTS session_part (message_id text NOT NULL, session_id text NOT NULL, ordinal integer NOT NULL,
    type text NOT NULL, call_id text, time_created integer NOT NULL, time_updated integer NOT NULL,
    data text NOT NULL, PRIMARY KEY (message_id, ordinal));
`)
db.prepare("INSERT OR IGNORE INTO session_v2 VALUES (?, ?, ?)").run(
  sessionId,
  process.cwd(),
  Date.now(),
)
let seq =
  db.prepare("SELECT max(seq) AS seq FROM session_message WHERE session_id = ?").get(sessionId)
    .seq ?? 0
let ids = 0
const newId = () => `msg_standin${Date.now()}${ids++}`

function message(type, data) {
  const id = newId()
  seq += 1
  const now = Date.now()
  db.prepare("INSERT INTO session_message VALUES (?, ?, ?, ?, ?, ?, ?)").run(
    id,
    sessionId,
    type,
    seq,
    now,
    now,
    JSON.stringify({ time: { created: now }, ...data }),
  )
  return id
}

function part(messageId, ordinal, data) {
  const now = Date.now()
  db.prepare("INSERT OR REPLACE INTO session_part VALUES (?, ?, ?, ?, ?, ?, ?, ?)").run(
    messageId,
    sessionId,
    ordinal,
    data.type,
    data.id ?? null,
    now,
    now,
    JSON.stringify(data),
  )
}

function complete(messageId, finish) {
  const now = Date.now()
  db.prepare("UPDATE session_message SET data = ? WHERE id = ?").run(
    JSON.stringify({ time: { created: now, completed: now }, agent: "build", content: [], finish }),
    messageId,
  )
}

// --- The plugins' event stream ---------------------------------------------------

/** Each plugin's subscription: the event types it asked for, events not yet read, a waiting read. */
const subscribers = []
function emit(type, data) {
  const event = { type, data: { sessionID: sessionId, ...data } }
  for (const subscriber of subscribers) {
    if (!subscriber.types.includes(type)) continue
    const wake = subscriber.wake
    subscriber.wake = null
    if (wake) wake({ value: event, done: false })
    else subscriber.queue.push(event)
  }
}
const context = {
  event: {
    subscribe: ({ types }) => {
      const subscriber = { types, queue: [], wake: null }
      subscribers.push(subscriber)
      return {
        [Symbol.asyncIterator]: () => ({
          next: () =>
            subscriber.queue.length > 0
              ? Promise.resolve({ value: subscriber.queue.shift(), done: false })
              : new Promise((resolve) => {
                  subscriber.wake = resolve
                }),
        }),
      }
    },
  },
}

async function loadPlugins() {
  for (const dir of config.plugins ?? []) {
    const plugin = (await import(pathToFileURL(join(dir, "index.js")).href)).default
    plugin.setup(context)
  }
}

// --- Screen and turns ------------------------------------------------------------

const history = ["OpenCode stand-in"]
let input = ""
let asking = false

function draw() {
  const rows = process.stdout.rows || 24
  const model = config.model ?? "OpenCode default"
  const box = [
    "  ┃",
    ...`${input}`.split("\n").map((line) => `  ┃  ${line}`),
    "  ┃",
    `  ┃  Build auto · ${model}`,
    `  ╹${"▀".repeat(40)}`,
    `  ${process.cwd()}   ctrl+p commands`,
  ]
  const bottom = asking
    ? ["  △ Permission required", "  $ touch build.log", "  Allow once (y)", ...box]
    : box
  const space = Math.max(0, rows - bottom.length - 1)
  const shown = history.slice(-space)
  const lines = [...shown, ...Array(space - shown.length).fill(""), ...bottom]
  process.stdout.write(`\u001b[2J\u001b[H${lines.join("\r\n")}`)
}

function reply(text) {
  const assistant = message("assistant", { agent: "build", content: [] })
  part(assistant, 0, { type: "text", text })
  complete(assistant, "stop")
  history.push(`  ${text}`)
  message("idle", { outcome: "succeeded" })
  emit("session.execution.succeeded", {})
  draw()
}

function submit(text) {
  history.push(`  ┃  ${text}`)
  emit("session.execution.started", {})
  message("user", { text, files: [] })
  if (text === "hello") {
    const assistant = message("assistant", { agent: "build", content: [] })
    part(assistant, 0, {
      type: "reasoning",
      text: "The user says hello. I will read the notes first.",
    })
    part(assistant, 1, {
      type: "tool",
      id: "call_read_1",
      name: "read",
      state: {
        status: "completed",
        input: { path: "notes.md" },
        content: [{ type: "text", text: "1: # Notes" }],
      },
    })
    complete(assistant, "tool-calls")
    setTimeout(() => reply("Hello from the stand-in"), 300)
  } else if (text === "ask") {
    const assistant = message("assistant", { agent: "build", content: [] })
    part(assistant, 0, {
      type: "tool",
      id: "call_shell_1",
      name: "shell",
      state: { status: "running", input: { command: "touch build.log" } },
    })
    asking = { assistant }
    emit("permission.asked", { id: "per_1", action: "shell", resources: ["touch build.log"] })
    draw()
  } else {
    setTimeout(() => reply(`Echo: ${text}`), 100)
  }
}

function answerPermission() {
  const { assistant } = asking
  asking = false
  emit("permission.replied", { requestID: "per_1", reply: "once" })
  part(assistant, 0, {
    type: "tool",
    id: "call_shell_1",
    name: "shell",
    state: {
      status: "completed",
      input: { command: "touch build.log" },
      content: [{ type: "text", text: "(no output, exit code 0)" }],
    },
  })
  complete(assistant, "tool-calls")
  reply("Command done")
}

process.stdin.setRawMode(true)
process.stdin.setEncoding("utf8")
process.stdout.write("\u001b[?2004h")
draw()

loadPlugins().then(() => {
  const prompt = argAfter("--prompt")
  if (prompt) submit(prompt)
})

process.stdin.on("data", (data) => {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: bracketed paste marks and terminal reports.
  const text = data.replace(/\u001b\[20[01]~/g, "").replace(/\u001b\[[IO]|\u001b\[\d+;\d+R/g, "")
  if (asking) {
    if (text === "y") answerPermission()
    return
  }
  for (const character of text) {
    if (character === "\r") {
      const line = input.trim()
      input = ""
      if (line === "quit") process.exit(0)
      if (line) submit(line)
      else draw()
    } else if (character === "\u007f") {
      input = input.slice(0, -1)
      draw()
    } else if (character >= " ") {
      input += character
      draw()
    }
  }
})
