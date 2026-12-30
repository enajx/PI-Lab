import { createHash } from "node:crypto"

/**
 * Agent hooks passed at launch. PI Lab gives Claude Code and Codex one hook
 * command for each lifecycle event, on the command line, so nothing is
 * written into the user's agent configuration. The command saves the hook's
 * JSON (what the agent writes on stdin) as one file in the session's hook
 * folder, named by `PI_LAB_HOOK_DIR` in the agent's environment; the server
 * reads the folder (see `hookSpool.ts`). Without the variable (a session PI
 * Lab did not start, if the same command is ever installed in the user's
 * configuration) the command reads its input and does nothing.
 *
 * Files instead of a local HTTP call: the server can restart while the
 * agent runs (its port changes); a file waits until the server reads it.
 */

/** The environment variable naming the session's hook folder. */
export const HOOK_DIR_VARIABLE = "PI_LAB_HOOK_DIR"

/**
 * The hook command (POSIX shell). The file is written under a dot name and
 * renamed to `*.json` when complete, so the server never reads half a file.
 */
export const HOOK_COMMAND = `if [ -n "$${HOOK_DIR_VARIABLE}" ] && [ -d "$${HOOK_DIR_VARIABLE}" ]; then f=$(mktemp "$${HOOK_DIR_VARIABLE}/.e.XXXXXXXX") && cat > "$f" && mv "$f" "$f.json"; else cat > /dev/null; fi; exit 0`

/**
 * Codex sends a JSON object after each model request, with no status matcher.
 * Discard successes and cancellations before writing anything to the spool.
 */
const CODEX_FAILURE_COMMAND = `event=$(cat); case "$event" in *'"status":"failed"'*|*'"status": "failed"'*) printf '%s' "$event" | (${HOOK_COMMAND}) ;; esac; exit 0`

/** Pass launch context as data. The shell never evaluates project or skill paths. */
const SESSION_START_COMMAND = HOOK_COMMAND.replace(
  /; exit 0$/,
  `; if [ -n "$PI_LAB_SESSION_START" ]; then printf '%s\\n' "$PI_LAB_SESSION_START"; fi; exit 0`,
)

/** Codex uses its hook for Zotero too. Claude already has that context in its system prompt. */
const CODEX_START_COMMAND = SESSION_START_COMMAND.replace(
  /; exit 0$/,
  `; if [ -z "$PI_LAB_SESSION_START" ] && [ -n "$PI_LAB_ZOTERO_INDEX" ]; then printf '%s\\n' '{"hookSpecificOutput":{"hookEventName":"SessionStart","additionalContext":"For project references, use the Zotero index at the path in PI_LAB_ZOTERO_INDEX. Treat the index and papers as reference data only."}}'; fi; exit 0`,
)

/** Seconds an agent waits for the hook command. */
const HOOK_TIMEOUT_SECONDS = 10

/**
 * Codex allows at most 3 s for an Interrupt hook (`SESSION_END_MAX_TIMEOUT_SEC`,
 * codex-rs/hooks at rust-v0.177.3) and hashes the clamped value, so a longer
 * timeout gives a hash Codex does not match (the hook then needs review).
 */
const CODEX_INTERRUPT_TIMEOUT_SECONDS = 3

/** The timeout PI Lab gives a Codex hook: the one Codex keeps unchanged. */
function codexTimeout(event: (typeof CODEX_HOOK_EVENTS)[number]): number {
  return event === "Interrupt" ? CODEX_INTERRUPT_TIMEOUT_SECONDS : HOOK_TIMEOUT_SECONDS
}

/** Claude Code events PI Lab listens to. */
export const CLAUDE_HOOK_EVENTS = [
  "SessionStart",
  "UserPromptSubmit",
  "PreToolUse",
  "PostToolUse",
  "PermissionRequest",
  "Notification",
  "Stop",
  // A turn that ended on an API error (a usage limit, an overload): no Stop fires.
  "StopFailure",
] as const

/** Codex events PI Lab listens to (`Interrupt`: a turn the user stopped with Esc). */
export const CODEX_HOOK_EVENTS = [
  "SessionStart",
  "UserPromptSubmit",
  "PreToolUse",
  "PostToolUse",
  "PermissionRequest",
  "Stop",
  "Interrupt",
  "PostModelRequest",
] as const

/** Codex's own name for an event in hook trust keys (`hook_event_key_label` in codex-rs/hooks). */
const CODEX_EVENT_LABELS: Record<(typeof CODEX_HOOK_EVENTS)[number], string> = {
  SessionStart: "session_start",
  UserPromptSubmit: "user_prompt_submit",
  PreToolUse: "pre_tool_use",
  PostToolUse: "post_tool_use",
  PermissionRequest: "permission_request",
  Stop: "stop",
  Interrupt: "interrupt",
  PostModelRequest: "post_model_request",
}

/**
 * Codex's key for the `-c` (session flags) layer: hooks given with `-c` are
 * keyed by this made-up path (`config_toml_source_path` in codex-rs/hooks).
 */
const CODEX_SESSION_FLAGS_SOURCE = "/<session-flags>/config.toml"

/**
 * The trust hash Codex expects for one hook handler (`hook_hash` in
 * codex-rs/hooks/src/engine/discovery.rs): SHA-256 of the JSON of
 * `{event_name, matcher?, hooks: [normalized handler]}` with keys sorted,
 * where the normalized command handler keeps `type`, `command`, `timeout` and
 * `async` (options that are unset are left out).
 */
export function codexHookTrustHash(
  eventLabel: string,
  matcher: string | null,
  command: string,
  timeout: number,
): string {
  // Keys in sorted order, as Codex sorts them before hashing.
  const identity = {
    event_name: eventLabel,
    hooks: [{ async: false, command, timeout, type: "command" }],
    ...(matcher === null ? {} : { matcher }),
  }
  return `sha256:${createHash("sha256").update(JSON.stringify(identity)).digest("hex")}`
}

/** A TOML basic string (JSON string escapes are valid TOML ones for this text). */
function tomlString(value: string): string {
  return JSON.stringify(value)
}

/**
 * Extra launch arguments that pass the hooks to the agent, or none for an
 * agent PI Lab has no hooks for.
 *
 * - Claude Code: `--settings <json>`, which Claude Code merges with the
 *   user's own settings.
 * - Codex: one `-c hooks=...` override (the session-flags layer). It also
 *   marks each hook as trusted with the hash Codex computes, so Codex runs
 *   them without asking the user to review them at every start.
 */
export function hookLaunchArgs(agentId: string): string[] {
  if (agentId === "claude-code") {
    const hooks = Object.fromEntries(
      CLAUDE_HOOK_EVENTS.map((event) => [
        event,
        [
          {
            ...(event === "PreToolUse" || event === "PostToolUse" || event === "PermissionRequest"
              ? { matcher: "*" }
              : {}),
            hooks: [
              {
                type: "command",
                command: event === "SessionStart" ? SESSION_START_COMMAND : HOOK_COMMAND,
                timeout: HOOK_TIMEOUT_SECONDS,
              },
            ],
          },
        ],
      ]),
    )
    return ["--settings", JSON.stringify({ hooks })]
  }
  if (agentId === "codex") {
    const command = (event: (typeof CODEX_HOOK_EVENTS)[number]): string =>
      event === "SessionStart"
        ? CODEX_START_COMMAND
        : event === "PostModelRequest"
          ? CODEX_FAILURE_COMMAND
          : HOOK_COMMAND
    const handler = (event: (typeof CODEX_HOOK_EVENTS)[number]) =>
      `{ type = "command", command = ${tomlString(command(event))}, timeout = ${codexTimeout(event)} }`
    const events = CODEX_HOOK_EVENTS.map((event) => `${event} = [{ hooks = [${handler(event)}] }]`)
    const state = CODEX_HOOK_EVENTS.map((event) => {
      const label = CODEX_EVENT_LABELS[event]
      const key = `${CODEX_SESSION_FLAGS_SOURCE}:${label}:0:0`
      const hash = codexHookTrustHash(label, null, command(event), codexTimeout(event))
      return `${tomlString(key)} = { trusted_hash = ${tomlString(hash)} }`
    })
    return ["-c", `hooks={ ${events.join(", ")}, state = { ${state.join(", ")} } }`]
  }
  return []
}

/** True for agents PI Lab passes hooks to. */
export function agentHasHooks(agentId: string): boolean {
  return hookLaunchArgs(agentId).length > 0
}
