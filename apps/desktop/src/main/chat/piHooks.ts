import { writeFileSync } from "node:fs"
import { join } from "node:path"

/** Pass a private extension to this CLI process only. Both CLIs load plain JS in a .ts file. */
export function piHookArgs(dir: string): string[] {
  const path = join(dir, "pi-lab-hooks.ts")
  writeFileSync(path, extension, { mode: 0o600, flag: "wx" })
  return ["--extension", path]
}

/** The session manager has the actual transcript path, even for a custom session directory. */
const extension = `
import { randomUUID } from "node:crypto"
import { renameSync, writeFileSync } from "node:fs"
import { join } from "node:path"

export default function(pi) {
  const dir = process.env.PI_LAB_HOOK_DIR
  if (!dir) return
  function emit(ctx, event, details) {
    if (ctx.agent?.kind === "sub") return
    const path = join(dir, randomUUID())
    writeFileSync(path, JSON.stringify({
      hook_event_name: event,
      session_id: ctx.sessionManager.getSessionId(),
      transcript_path: ctx.sessionManager.getSessionFile(),
      ...details,
    }), {mode: 0o600, flag: "wx"})
    renameSync(path, path + ".json")
  }
  const start = (e, ctx) => emit(ctx, "SessionStart", { source: e.reason })
  pi.on("session_start", start)
  pi.on("session_switch", start)
  pi.on("agent_start", (_, ctx) => emit(ctx, "UserPromptSubmit"))
  pi.on("tool_call", (e, ctx) => emit(ctx, "PreToolUse", { tool_name: e.toolName, tool_input: e.input }))
  pi.on("tool_result", (_, ctx) => emit(ctx, "PostToolUse"))
  pi.on("tool_approval_requested", (e, ctx) => emit(ctx, "PermissionRequest", { tool_name: e.toolName }))
  pi.on("tool_approval_resolved", (_, ctx) => emit(ctx, "PostToolUse"))
  pi.on("agent_end", (e, ctx) => {
    if (e.willContinue) return
    const last = e.messages.findLast(m => m.role === "assistant")
    const text = last?.content.filter(b => b.type === "text").map(b => b.text).join(" ")
    emit(ctx, "Stop", { last_assistant_message: text })
  })
}
`
