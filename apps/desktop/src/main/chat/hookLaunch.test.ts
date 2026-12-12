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
})
