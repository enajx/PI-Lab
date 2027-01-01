import { execFileSync } from "node:child_process"
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, test } from "vitest"
import { codexHookTrustHash, HOOK_COMMAND, hookGroups, hookLaunchArgs } from "./hookLaunch"

describe("agent hooks", () => {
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

  test("keep hook definitions out of agent arguments", () => {
    expect(hookLaunchArgs("codex")).toEqual(["--no-daemon"])
    expect(hookLaunchArgs("claude-code")).toEqual([])
    expect(hookGroups("codex").Stop?.[0]?.hooks[0]?.command).toBe(HOOK_COMMAND)
    expect(hookGroups("claude-code").PreToolUse?.[0]?.matcher).toBe("*")
  })

  test("another process inheriting the hook folder cannot report into the tab", ({
    onTestFinished,
  }) => {
    const dir = mkdtempSync(join(tmpdir(), "pl-hook-"))
    onTestFinished(() => rmSync(dir, { force: true, recursive: true }))
    const env = { PI_LAB_HOOK_DIR: dir }
    execFileSync("/bin/sh", ["-c", HOOK_COMMAND], { input: "{}", env })
    execFileSync(
      process.execPath,
      ["-e", 'require("node:child_process").execSync(process.env.HOOK, {input:"{}"})'],
      { env: { ...env, HOOK: HOOK_COMMAND } },
    )
    expect(readdirSync(dir).filter((file) => file.endsWith(".json"))).toHaveLength(1)
  })

  test("other agents get no hooks", () => {
    expect(hookLaunchArgs("gemini")).toEqual([])
  })

  test("the Codex PostModelRequest command only writes failures to the hook folder", ({
    onTestFinished,
  }) => {
    const dir = mkdtempSync(join(tmpdir(), "pl-codex-hook-"))
    onTestFinished(() => rmSync(dir, { force: true, recursive: true }))
    const command = hookGroups("codex").PostModelRequest?.[0]?.hooks[0]?.command
    if (!command) throw Error("Missing PostModelRequest hook")
    const run = (event: Record<string, unknown>) =>
      execFileSync("/bin/sh", ["-c", command], {
        input: JSON.stringify({ hook_event_name: "PostModelRequest", ...event }),
        env: { PI_LAB_HOOK_DIR: dir },
      })
    run({ status: "completed", response_id: "private".repeat(30000) })
    run({ status: "cancelled" })
    expect(readdirSync(dir)).toEqual([])
    run({ status: "failed", error: "You’ve hit your usage limit." })
    const files = readdirSync(dir).filter((file) => file.endsWith(".json"))
    expect(files).toHaveLength(1)
    expect(JSON.parse(readFileSync(join(dir, files[0] ?? ""), "utf8"))).toMatchObject({
      status: "failed",
      error: "You’ve hit your usage limit.",
    })
  })
})

test("Codex does not need to clamp Interrupt's timeout before checking trust", () => {
  expect(hookGroups("codex").Interrupt?.[0]?.hooks[0]?.timeout).toBe(3)
})
