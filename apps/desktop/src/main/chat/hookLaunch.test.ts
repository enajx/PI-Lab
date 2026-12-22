import { execFileSync } from "node:child_process"
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, test } from "vitest"
import { codexHookTrustHash, HOOK_COMMAND, hookLaunchArgs } from "./hookLaunch"

describe("hooks passed at launch", () => {
  test("the Codex trust hash matches Codex's own test values", () => {
    // From codex-rs/core/tests/suite/hooks.rs (openai/codex main, read 2026-12-12):
    // a plugin's PreToolUse and PostToolUse hooks with this matcher and command,
    // default timeout 600, approved with these hashes.
    // biome-ignore lint/suspicious/noTemplateCurlyInString: Codex's own placeholder, not a template.
    const command = "python3 -I -S ${PLUGIN_ROOT}/hooks/pre_tool_use_hook.py"
    expect(codexHookTrustHash("pre_tool_use", "^Bash$", command, 600)).toBe(
      "sha256:c9ee1aca1b5d8c72b99df6571c87d61350b09f7f4594ae30e7250a2027e9d76b",
    )
    expect(codexHookTrustHash("post_tool_use", "^Bash$", command, 600)).toBe(
      "sha256:9eef43ad6f26b1f9b94f318a50445f8bb62c363da08152a2966b73d308bf42ba",
    )
  })

  test("Codex gets one -c hooks override with every event and its trust", () => {
    const [flag, override] = hookLaunchArgs("codex")
    expect(flag).toBe("-c")
    expect(override).toMatch(/^hooks=\{ SessionStart = \[\{ hooks = \[\{ type = "command"/)
    expect(override).toContain(
      `"/<session-flags>/config.toml:stop:0:0" = { trusted_hash = "${codexHookTrustHash("stop", null, HOOK_COMMAND, 10)}" }`,
    )
  })

  test("Claude Code gets --settings with the hook command per event", () => {
    const [flag, json] = hookLaunchArgs("claude-code")
    expect(flag).toBe("--settings")
    const hooks = JSON.parse(json ?? "{}").hooks
    expect(hooks.Stop[0].hooks[0].command).toBe(HOOK_COMMAND)
    expect(hooks.PreToolUse[0].matcher).toBe("*")
  })

  test("other agents get no hooks", () => {
    expect(hookLaunchArgs("gemini")).toEqual([])
  })

  test("the Codex PostModelRequest command only writes failures to the hook folder", ({
    onTestFinished,
  }) => {
    const dir = mkdtempSync(join(tmpdir(), "pl-codex-hook-"))
    onTestFinished(() => rmSync(dir, { force: true, recursive: true }))
    const override = hookLaunchArgs("codex")[1] ?? ""
    const command = /PostModelRequest = .*?command = ("(?:[^"\\]|\\.)*")/.exec(override)?.[1]
    expect(command).toBeDefined()
    const run = (event: Record<string, unknown>) =>
      execFileSync("/bin/sh", ["-c", JSON.parse(command ?? '""')], {
        input: JSON.stringify({ hook_event_name: "PostModelRequest", ...event }),
        env: { PI_LAB_HOOK_DIR: dir },
      })
    run({ status: "completed", response_id: "private".repeat(30000) })
    run({ status: "cancelled" })
    expect(readdirSync(dir)).toEqual([])
    run({ status: "failed", error: "You’ve hit your usage limit." })
    const files = readdirSync(dir)
    expect(files).toHaveLength(1)
    expect(JSON.parse(readFileSync(join(dir, files[0] ?? ""), "utf8"))).toMatchObject({
      status: "failed",
      error: "You’ve hit your usage limit.",
    })
  })
})

describe("Codex trusts every hook PI Lab passes", () => {
  /**
   * Codex's timeout normalization before hashing (`normalize_command_hook`,
   * codex-rs/hooks/src/engine/discovery.rs at rust-v0.177.3): SessionEnd and
   * Interrupt are clamped to 1..3 s, every other event to at least 1 s.
   */
  const codexTimeout = (event: string, timeout: number): number =>
    event === "SessionEnd" || event === "Interrupt"
      ? Math.min(Math.max(timeout, 1), 3)
      : Math.max(timeout, 1)
  const labels: Record<string, string> = {
    SessionStart: "session_start",
    UserPromptSubmit: "user_prompt_submit",
    PreToolUse: "pre_tool_use",
    PostToolUse: "post_tool_use",
    PostModelRequest: "post_model_request",
    PermissionRequest: "permission_request",
    Stop: "stop",
    Interrupt: "interrupt",
  }

  test.each(Object.keys(labels))("%s: the trust hash is the one Codex computes", (event) => {
    const override = hookLaunchArgs("codex")[1] ?? ""
    const handler = new RegExp(
      `${event} = \\[\\{ hooks = \\[\\{ type = "command", command = ("(?:[^"\\\\]|\\\\.)*"), timeout = (\\d+) \\}\\] \\}\\]`,
    ).exec(override)
    expect(handler).not.toBeNull()
    const command = JSON.parse(handler?.[1] ?? '""')
    const timeout = Number(handler?.[2])
    const label = labels[event] ?? ""
    const trusted = new RegExp(
      `"/<session-flags>/config.toml:${label}:0:0" = \\{ trusted_hash = "([^"]+)" \\}`,
    ).exec(override)?.[1]
    expect(trusted).toBe(codexHookTrustHash(label, null, command, codexTimeout(event, timeout)))
    // No clamping warning either: the given timeout is the one Codex keeps.
    expect(codexTimeout(event, timeout)).toBe(timeout)
  })
})
