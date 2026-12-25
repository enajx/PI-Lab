// Stand-in for Claude Code, Codex and agy in chat view tests. Never the real agent.
//
// Usage: node chatStandIn.cjs <claude|codex|agy> [agent arguments...]
//
// agy: reads PI Lab's `pi-lab` entry from $GEMINI_HOME/config/hooks.json (as
// installed from the setup wizard), sends camelCase payloads and writes
// agy's transcript steps (requests and replies only).
//
// It draws a small TUI-like screen, writes a transcript in the provider's
// format, runs the hook command PI Lab passed at launch (Claude: --settings
// JSON; Codex: -c hooks={...} TOML) with each event's JSON on stdin, and
// answers keypresses. Messages it understands:
// - "hello": a reply after some work (thinking, a Read tool call);
// - "run tool": a Bash command that needs permission (a Claude or Codex
//   permission menu on screen); Allow runs it;
// - "make a plan": a plan to approve (Claude ExitPlanMode menu, Codex
//   "Implement this plan?" list).
// - "PI Lab review: …" (PI Lab asking the agent to review its own work): a
//   reply that ends with "VERDICT: APPROVE";
// Anything else gets "Echo: <text>".

const { execSync } = require("node:child_process")
const { appendFileSync, existsSync, mkdirSync, readFileSync } = require("node:fs")
const { randomUUID } = require("node:crypto")
const { join } = require("node:path")

const format = process.argv[2]
const args = process.argv.slice(3)
const cwd = process.cwd()

function argAfter(flag) {
  const index = args.indexOf(flag)
  return index >= 0 ? args[index + 1] : undefined
}

// The hook command PI Lab passed, per event.
const hookCommands = {}
if (format === "claude") {
  const settings = argAfter("--settings")
  if (settings) {
    for (const [event, groups] of Object.entries(JSON.parse(settings).hooks ?? {})) {
      hookCommands[event] = groups.flatMap((group) => group.hooks.map((hook) => hook.command))
    }
  }
} else if (format === "agy") {
  const file = join(process.env.GEMINI_HOME, "config", "hooks.json")
  const entry = JSON.parse(readFileSync(file, "utf8"))["pi-lab"] ?? {}
  for (const [event, groups] of Object.entries(entry)) {
    hookCommands[event] = groups.flatMap((group) => group.hooks.map((hook) => hook.command))
  }
} else {
  const override = args.find((arg, index) => args[index - 1] === "-c" && arg.startsWith("hooks="))
  if (override) {
    const events = override.slice("hooks={ ".length).split(/, (?=[A-Z][A-Za-z]+ = \[)/)
    for (const part of events) {
      const event = /^([A-Z][A-Za-z]+) = \[/.exec(part)?.[1]
      const command = /command = ("(?:[^"\\]|\\.)*")/.exec(part)?.[1]
      if (event && command) hookCommands[event] = [JSON.parse(command)]
    }
  }
}

// A resumed agent appends to its original transcript, even in a different terminal.
const resumeId = argAfter(
  format === "claude" ? "--resume" : format === "codex" ? "resume" : "--conversation",
)
const sessionId =
  resumeId ?? (format === "claude" ? argAfter("--session-id") : null) ?? randomUUID()
const transcript =
  format === "agy"
    ? join(
        process.env.GEMINI_HOME,
        "antigravity-cli",
        "brain",
        sessionId,
        ".system_generated",
        "logs",
        "transcript.jsonl",
      )
    : format === "claude"
      ? join(
          process.env.CLAUDE_CONFIG_DIR,
          "projects",
          cwd.replace(/[^a-zA-Z0-9]/g, "-"),
          `${sessionId}.jsonl`,
        )
      : join(
          process.env.CODEX_HOME,
          "sessions",
          "2026",
          "12",
          "12",
          `rollout-2026-12-12T10-00-00-${sessionId}.jsonl`,
        )
mkdirSync(join(transcript, ".."), { recursive: true })

/** A fake clock, so the work in a turn lasts 2m 14s. */
let clock = Date.now()
const stamp = (advanceMs = 0) => {
  clock += advanceMs
  return new Date(clock).toISOString()
}

/** agy's events for the ones the stand-in fires (agy has no prompt or tool events here). */
const AGY_EVENTS = { SessionStart: "SessionStart", UserPromptSubmit: "PreInvocation", Stop: "Stop" }

function hook(event, extra = {}) {
  const name = format === "agy" ? AGY_EVENTS[event] : event
  if (!name) return
  const payload =
    format === "agy"
      ? { hookEventName: name, conversationId: sessionId, transcriptPath: transcript, cwd }
      : {
          hook_event_name: event,
          session_id: sessionId,
          transcript_path: transcript,
          cwd,
          ...extra,
        }
  for (const command of hookCommands[name] ?? []) {
    execSync(command, { shell: "/bin/sh", input: JSON.stringify(payload), env: process.env })
  }
}

let agyStep =
  format === "agy" && existsSync(transcript)
    ? readFileSync(transcript, "utf8").split("\n").filter(Boolean).length
    : 0
function agyStepRecord(source, type, content) {
  write({ step_index: agyStep++, source, type, content, created_at: stamp(1000) })
}

function write(record) {
  appendFileSync(transcript, `${JSON.stringify(record)}\n`)
}

// --- Transcript records per provider ---------------------------------------
// Codex: the format of Codex 0.177 (`event_msg` `item_completed`), from a real rollout.

const codexCalls = new Map()

function codexItem(timestamp, item) {
  write({
    timestamp,
    type: "event_msg",
    payload: { type: "item_completed", item: { id: randomUUID(), ...item } },
  })
}

function userMessage(text) {
  if (format === "agy") {
    agyStepRecord("USER_EXPLICIT", "USER_INPUT", `<USER_REQUEST>\n${text}\n</USER_REQUEST>`)
  } else if (format === "claude") {
    write({
      type: "user",
      uuid: randomUUID(),
      timestamp: stamp(),
      sessionId,
      message: { role: "user", content: text },
    })
  } else {
    codexItem(stamp(), {
      type: "UserMessage",
      content: [{ type: "text", text, text_elements: [] }],
    })
  }
}

function assistantText(text) {
  if (format === "agy") {
    agyStepRecord("MODEL", "PLANNER_RESPONSE", text)
  } else if (format === "claude") {
    write({
      type: "assistant",
      uuid: randomUUID(),
      timestamp: stamp(1000),
      message: { id: randomUUID(), role: "assistant", content: [{ type: "text", text }] },
    })
  } else {
    codexItem(stamp(1000), {
      type: "AgentMessage",
      content: [{ type: "Text", text }],
      phase: "final_answer",
    })
  }
}

function thinking(text) {
  if (format === "agy") {
    agyStepRecord("MODEL", "PLANNER_RESPONSE", "")
  } else if (format === "claude") {
    write({
      type: "assistant",
      uuid: randomUUID(),
      timestamp: stamp(1000),
      message: {
        id: randomUUID(),
        role: "assistant",
        content: [{ type: "thinking", thinking: text }],
      },
    })
  } else {
    codexItem(stamp(1000), { type: "Reasoning", summary: [{ type: "summary_text", text }] })
  }
}

function toolCall(id, name, input) {
  if (format === "agy") {
    agyStepRecord("MODEL", "TOOL_CALL", "")
  } else if (format === "claude") {
    write({
      type: "assistant",
      uuid: randomUUID(),
      timestamp: stamp(1000),
      message: {
        id: randomUUID(),
        role: "assistant",
        content: [{ type: "tool_use", id, name, input }],
      },
    })
  } else {
    // Codex 0.177 writes the call as a code-mode script; the command shows on completion.
    codexCalls.set(id, input.command)
    write({
      timestamp: stamp(1000),
      type: "response_item",
      payload: {
        type: "custom_tool_call",
        call_id: id,
        name: "exec",
        input: `text(await tools.exec_command({cmd:${JSON.stringify(input.command[2])}}))\n`,
      },
    })
  }
}

function toolResult(id, text, advanceMs) {
  if (format === "agy") {
    clock += advanceMs
    agyStepRecord("SYSTEM", "TOOL_RESULT", "")
  } else if (format === "claude") {
    write({
      type: "user",
      uuid: randomUUID(),
      timestamp: stamp(advanceMs),
      message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: text }] },
    })
  } else {
    codexItem(stamp(advanceMs), {
      type: "CommandExecution",
      id,
      command: codexCalls.get(id),
      aggregated_output: text,
      exit_code: 0,
      status: "completed",
    })
  }
}

function turnEnd() {
  if (format === "claude") {
    write({ type: "system", subtype: "turn_duration", timestamp: stamp(), durationMs: 1 })
  } else if (format === "codex") {
    write({ timestamp: stamp(), type: "event_msg", payload: { type: "task_complete" } })
  }
  hook("Stop")
  mode = "prompt"
  draw()
}

// --- Screen -----------------------------------------------------------------

const history = []
/** An Enter this soon after typed text is taken as part of a paste (a new line). */
const PASTE_BURST_MS = 400
let lastTextAt = 0
/** Codex only: the file popup is open (the next Enter picks the file). */
let popupOpen = false
let input = ""
/** "prompt" | "permission" | "plan" */
let mode = "prompt"
let cursor = 0

const RULE = "─".repeat(60)

function menuLines() {
  if (format === "claude") {
    if (mode === "permission") {
      return [
        RULE,
        " Bash command",
        "",
        " touch build.log",
        "",
        " Do you want to proceed?",
        ` ${cursor === 0 ? "❯" : " "} 1. Yes`,
        ` ${cursor === 1 ? "❯" : " "} 2. Yes, and don't ask again for touch commands in this project`,
        ` ${cursor === 2 ? "❯" : " "} 3. No`,
        "",
        " Esc to cancel · Tab to amend",
      ]
    }
    return [
      RULE,
      " Claude has written up a plan and is ready to execute. Would you like to",
      " proceed?",
      ` ${cursor === 0 ? "❯" : " "} 1. Yes, and auto-accept edits`,
      ` ${cursor === 1 ? "❯" : " "} 2. Yes, manually approve edits`,
      ` ${cursor === 2 ? "❯" : " "} 3. Tell Claude what to change`,
      "      shift+tab to approve with this feedback",
      "",
      " ctrl+g to edit in nano · ~/.claude/plans/stand-in-plan.md",
    ]
  }
  if (mode === "permission") {
    return [
      "  Would you like to run the following command?",
      "",
      "  $ touch build.log",
      "",
      `${cursor === 0 ? "›" : " "} 1. Yes, proceed (y)`,
      `${cursor === 1 ? "›" : " "} 2. Yes, and don't ask again for commands that start with \`touch\` (p)`,
      `${cursor === 2 ? "›" : " "} 3. No, and tell Codex what to do differently (esc)`,
      "",
      "  Press enter to confirm or esc to cancel",
    ]
  }
  return [
    "  Implement this plan?",
    "",
    `${cursor === 0 ? "›" : " "} 1. Yes, implement this plan          Switch to Default and start coding`,
    `${cursor === 1 ? "›" : " "} 2. Yes, clear context and implement  Fresh thread with this plan`,
    `${cursor === 2 ? "›" : " "} 3. No, stay in Plan mode             Continue planning with the model`,
    "",
    "  enter select · esc back",
  ]
}

function draw() {
  const rows = process.stdout.rows || 24
  const bottom =
    mode === "prompt"
      ? format !== "codex"
        ? [RULE, ...`${format === "agy" ? ">" : "❯"} ${input}`.split("\n"), RULE]
        : [
            ...`› ${input}`.split("\n").map((line, index) => (index === 0 ? line : `  ${line}`)),
            "",
            "  ? for shortcuts",
          ]
      : menuLines()
  const space = Math.max(0, rows - bottom.length - 1)
  const shown = history.slice(-space)
  const lines = [...shown, ...Array(space - shown.length).fill(""), ...bottom]
  process.stdout.write(`\u001b[2J\u001b[H${lines.join("\r\n")}`)
}

function say(text) {
  history.push(`● ${text}`)
  draw()
}

// --- Turns ------------------------------------------------------------------

/** Messages sent so far (for Up's history recall). */
const sent = []

function submit(text) {
  sent.push(text)
  history.push(`> ${text}`)
  hook("UserPromptSubmit", { prompt: text })
  userMessage(text)
  if (text === "hello") {
    thinking("The user says hello. I will read the notes first.")
    const [readTool, readInput] =
      format === "claude"
        ? ["Read", { file_path: "notes.md" }]
        : ["shell", { command: ["/bin/zsh", "-lc", "cat notes.md"] }]
    hook("PreToolUse", { tool_name: readTool, tool_input: readInput })
    toolCall("call-read-1", readTool, readInput)
    toolResult("call-read-1", "# Notes".repeat(12000), 132_000)
    hook("PostToolUse", { tool_name: readTool })
    assistantText("Hello from the stand-in")
    say("Hello from the stand-in")
    turnEnd()
  } else if (text === "run tool") {
    // Real times in this turn, so the wait for the answer shows in the work line.
    clock = Date.now()
    const name = format === "claude" ? "Bash" : "shell"
    const toolInput =
      format === "claude"
        ? { command: "touch build.log", description: "Create the build log" }
        : { command: ["/bin/zsh", "-lc", "touch build.log"] }
    toolCall("call-bash-1", name, toolInput)
    hook("PermissionRequest", { tool_name: name, tool_input: toolInput })
    mode = "permission"
    cursor = 0
    draw()
  } else if (text === "ask me") {
    assistantText("Is the plot ready?")
    say("Is the plot ready?")
    turnEnd()
  } else if (text === "make a plan") {
    if (format === "claude") {
      const plan = "1. Read the data\n2. Plot the results"
      toolCall("call-plan-1", "ExitPlanMode", { plan })
      hook("PermissionRequest", { tool_name: "ExitPlanMode", tool_input: { plan } })
    } else {
      assistantText("Plan: 1. Read the data 2. Plot the results")
    }
    mode = "plan"
    cursor = 0
    draw()
  } else if (text.startsWith("PI Lab review:")) {
    const reply = "Checked the work against the item.\nVERDICT: APPROVE"
    assistantText(reply)
    say(reply)
    turnEnd()
  } else if (text === "size") {
    const size = `Size: ${process.stdout.columns}x${process.stdout.rows}`
    assistantText(size)
    say(size)
    turnEnd()
  } else {
    assistantText(`Echo: ${text}`)
    say(`Echo: ${text}`)
    turnEnd()
  }
}

/** The option chosen on the menu (0-based), from a number key or Enter. */
/** Claude only: feedback being typed at the plan menu, or null. */
let feedback = null

/** Claude keeps the user's words with the rejected plan (as Claude Code 2.1.332 does). */
function rejectPlan(words) {
  feedback = null
  mode = "working"
  write({
    type: "user",
    uuid: randomUUID(),
    timestamp: stamp(1000),
    toolDenialKind: "user-rejected",
    userFeedback: words,
    message: {
      role: "user",
      content: [
        {
          type: "tool_result",
          tool_use_id: "call-plan-1",
          is_error: true,
          content: `The user doesn't want to proceed with this tool use. The tool use was rejected (eg. if it was a file edit, the new_string was NOT written to the file). To tell you how to proceed, the user said:\n${words}`,
        },
      ],
    },
  })
  assistantText("Changing the plan")
  say("Changing the plan")
  turnEnd()
}

function answer(choice) {
  const finished = mode
  mode = "working"
  if (finished === "permission") {
    if (choice === 2) {
      toolResult("call-bash-1", "The user did not allow this command.", 1000)
      assistantText("Command not run")
      say("Command not run")
    } else {
      hook("PostToolUse", { tool_name: format === "claude" ? "Bash" : "shell" })
      clock = Date.now()
      toolResult("call-bash-1", "", 0)
      assistantText("Command done")
      say("Command done")
    }
  } else {
    if (format === "claude") toolResult("call-plan-1", "User approved the plan.", 1000)
    const text = choice === 2 ? "Still planning" : "Plan approved"
    assistantText(text)
    say(text)
  }
  turnEnd()
}

process.stdin.setRawMode(true)
process.stdin.setEncoding("utf8")
process.stdout.write("\u001b[?2004h")
/**
 * Codex only, like crossterm: after a resize Codex asks the terminal for the
 * cursor position and reads no keys until the reply comes, or 2 s pass.
 */
let positionWait = null
if (format === "codex") {
  process.stdout.write("\u001b[?1004h")
  process.on("SIGWINCH", () => {
    process.stdout.write("\u001b[6n")
    const held = []
    positionWait = { held, timer: setTimeout(() => releaseKeys(), 2_000) }
    draw()
  })
}

function releaseKeys() {
  if (positionWait === null) return
  clearTimeout(positionWait.timer)
  const held = positionWait.held
  positionWait = null
  for (const data of held) onKeys(data)
}
hook("SessionStart", { source: "startup" })
history.push(
  format === "claude"
    ? "Claude Code stand-in"
    : format === "codex"
      ? "Codex stand-in"
      : "Gemini stand-in",
)
draw()

process.stdin.on("data", (data) => {
  // Every byte the agent receives, for tests that check no stray key arrives.
  if (process.env.STAND_IN_KEY_LOG) {
    appendFileSync(process.env.STAND_IN_KEY_LOG, `${JSON.stringify({ at: Date.now(), data })}\n`)
  }
  if (positionWait !== null) {
    // biome-ignore lint/suspicious/noControlCharactersInRegex: the cursor position reply.
    if (/\u001b\[\d+;\d+R/.test(data)) releaseKeys()
    else positionWait.held.push(data)
    return
  }
  onKeys(data)
})

function onKeys(data) {
  // Terminal reports are events, not typed text (as crossterm reads them):
  // focus in and out, cursor position replies.
  // biome-ignore lint/suspicious/noControlCharactersInRegex: escape sequences from the terminal.
  const reports = /\u001b\[[IO]|\u001b\[\d+;\d+R/g
  // biome-ignore lint/suspicious/noControlCharactersInRegex: bracketed paste marks.
  const text = data.replace(/\u001b\[20[01]~/g, "").replace(reports, "")
  if (text === "") return
  // Claude's "Tell Claude what to change": typed feedback, then Enter.
  if (mode === "plan" && feedback !== null) {
    if (text === "\r") return rejectPlan(feedback)
    feedback += text
    return
  }
  if (mode === "plan" && format === "claude" && text === "3") {
    feedback = ""
    return
  }
  if (mode === "permission" || mode === "plan") {
    if (text === "\u001b[B") cursor = Math.min(2, cursor + 1)
    else if (text === "\u001b[A") cursor = Math.max(0, cursor - 1)
    else if (format === "claude" && /^[1-3]$/.test(text)) return answer(Number(text) - 1)
    else if (format === "codex" && text === "\r") return answer(cursor)
    else if (text === "\u001b") return answer(2)
    draw()
    return
  }
  if (mode !== "prompt") return
  // Like Codex: Up recalls the previous message into the input line, Down clears it.
  if (text === "\u001b[A") {
    input = sent.at(-1) ?? input
    draw()
    return
  }
  if (text === "\u001b[B") {
    input = ""
    draw()
    return
  }
  // Like Codex's paste-burst handling: an Enter that comes right after fast
  // typed text joins it as a new line instead of sending it.
  const burst = Date.now() - lastTextAt < PASTE_BURST_MS
  for (const character of text) {
    if (character === "\r" && popupOpen) {
      // Like Codex's file popup: Enter picks the file, the message is not sent.
      popupOpen = false
      draw()
    } else if (character === "\r" && (burst || input.trim() === "ignore enter")) {
      if (burst) input += "\n"
      draw()
    } else if (character === "\r") {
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
      lastTextAt = Date.now()
      // Like Codex's file popup: `@notes` is completed to the file name.
      if (format === "codex" && input.endsWith("@notes")) {
        input = `${input.slice(0, -"@notes".length)}notes.md`
        popupOpen = true
      }
      draw()
    }
  }
}
