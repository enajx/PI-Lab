import { createHash } from "node:crypto"

/** The environment variable naming the session's hook folder. */
export const HOOK_DIR_VARIABLE = "PI_LAB_HOOK_DIR"

/** agy also runs its reply command outside PI Lab. Keep its existing event writer intact. */
export const SPOOL_COMMAND = `if [ -n "$${HOOK_DIR_VARIABLE}" ] && [ -d "$${HOOK_DIR_VARIABLE}" ]; then f=$(mktemp "$${HOOK_DIR_VARIABLE}/.e.XXXXXXXX") && cat > "$f" && mv "$f" "$f.json"; else cat > /dev/null; fi; exit 0`

/**
 * Only the agent that first reports into this launch's private folder may
 * write events. Nested CLI processes inherit the folder but have a different
 * PID. Use noclobber to claim the folder even if two hooks start together.
 * Rename each completed event so the server never reads a partial file.
 */
export const HOOK_COMMAND = `d="$${HOOK_DIR_VARIABLE}"; if [ -z "$d" ] || [ ! -d "$d" ]; then cat >/dev/null; exit 0; fi; if [ ! -f "$d/.owner" ]; then (set -C; echo "$PPID" > "$d/.owner") 2>/dev/null || :; fi; if ! read -r owner < "$d/.owner" || [ "$owner" != "$PPID" ]; then cat >/dev/null; exit 0; fi; ${SPOOL_COMMAND}`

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
export const CODEX_EVENT_LABELS: Record<(typeof CODEX_HOOK_EVENTS)[number], string> = {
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

interface HookGroup {
  matcher?: string
  hooks: Array<{ type: string; command: string; timeout: number }>
}

/** Hook groups for the agent's user settings file. */
export function hookGroups(agentId: string): Record<string, HookGroup[]> {
  if (agentId === "claude-code") {
    return Object.fromEntries(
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
  }
  if (agentId === "codex") {
    const command = (event: (typeof CODEX_HOOK_EVENTS)[number]): string =>
      event === "SessionStart"
        ? CODEX_START_COMMAND
        : event === "PostModelRequest"
          ? CODEX_FAILURE_COMMAND
          : HOOK_COMMAND
    return Object.fromEntries(
      CODEX_HOOK_EVENTS.map((event) => [
        event,
        [{ hooks: [{ type: "command", command: command(event), timeout: codexTimeout(event) }] }],
      ]),
    )
  }
  return {}
}

/** Keep Codex from sharing the first tab's hook folder with later tabs. */
export function hookLaunchArgs(agentId: string): string[] {
  return agentId === "codex" ? ["--no-daemon"] : []
}
