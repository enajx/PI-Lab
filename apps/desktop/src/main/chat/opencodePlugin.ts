/**
 * PI Lab's OpenCode plugin: OpenCode's counterpart of the hook command that
 * Claude Code and Codex get at launch (`hookLaunch.ts`). OpenCode (2.5.1) has
 * no command hooks; it loads server plugins from the folders listed in
 * `plugins`, which PI Lab passes in `OPENCODE_CONFIG_CONTENT` (see
 * `setup/opencodeLaunch.ts`), so nothing is written to the user's OpenCode
 * config. The file is plain JavaScript with no imports from OpenCode.
 *
 * It follows OpenCode's event stream (`ctx.event.subscribe`) and saves the
 * events that change the agent's state as JSON files in the folder named by
 * `PI_LAB_HOOK_DIR`, the same way the hook command does (written under a dot
 * name, then renamed to `*.json`). Without the variable (a run PI Lab did not
 * give a hook folder) it does nothing. Each file is
 * `{ hook_event_name, session_id, tool_name?, tool_input?, usage_limit? }` with OpenCode's
 * event type as the name (`hookEvents.ts` maps them to states).
 */

/** OpenCode events the plugin saves. */
export const OPENCODE_STATE_EVENTS = [
  "session.execution.started",
  "session.execution.succeeded",
  "session.execution.failed",
  "session.execution.interrupted",
  "permission.asked",
  "permission.replied",
  "form.created",
  "form.replied",
  "form.cancelled",
] as const

export const OPENCODE_PLUGIN_SOURCE = `// PI Lab state plugin for OpenCode (written by PI Lab; changes are overwritten).
import { renameSync, writeFileSync } from "node:fs"
import { join } from "node:path"

const TYPES = ${JSON.stringify(OPENCODE_STATE_EVENTS)}

// Only the final execution failure counts. Keep the response body and message out of the spool.
function usageLimit(error) {
  if (error?.status != null) return error.status === 429
  return ["rate_limit", "rate_limit_error", "rate_limit_exceeded", "usage_limit_reached",
    "insufficient_quota", "quota_exceeded"].includes(error?.type)
}

function save(dir, payload) {
  const name = ".e." + Date.now() + "." + Math.random().toString(36).slice(2)
  const temporary = join(dir, name)
  writeFileSync(temporary, JSON.stringify(payload))
  renameSync(temporary, temporary + ".json")
}

export default {
  id: "pi-lab",
  setup(ctx) {
    const dir = process.env.PI_LAB_HOOK_DIR
    if (!dir) return
    const controller = new AbortController()
    void (async () => {
      try {
        for await (const event of ctx.event.subscribe({ types: TYPES, signal: controller.signal })) {
          const data = event.data ?? {}
          save(dir, {
            hook_event_name: event.type,
            session_id: data.sessionID ?? null,
            ...(event.type === "session.execution.failed" ? { usage_limit: usageLimit(data.error) } : {}),
            ...(event.type === "permission.asked"
              ? { tool_name: data.action, tool_input: { resources: data.resources ?? [] } }
              : {}),
          })
        }
      } catch (error) {
        if (!controller.signal.aborted) console.error("[pi-lab] OpenCode state plugin stopped:", error)
      }
    })()
    return () => controller.abort()
  },
}
`
