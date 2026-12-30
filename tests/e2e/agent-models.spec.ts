import { readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { test } from "./fixtures/chatProfile"
import { expect } from "./fixtures/playwright"
import { connectServer } from "./fixtures/serverClient"

/** Native launch dialog with stand-ins for the Claude SDK, Codex and Antigravity catalogs. */
test("New session lists the current model generation for the selected agent", async ({
  profile,
}) => {
  test.skip(process.platform === "win32", "Stand-in agents use POSIX scripts")
  await writeFile(
    join(profile.dir, "stand-in"),
    `#!/usr/bin/env node
require("node:readline").createInterface({ input: process.stdin }).on("line", line => {
  const request = JSON.parse(line)
  if (request.request?.subtype !== "initialize") return
  const models = [
    { value: "default", displayName: "Default (recommended)" },
    { value: "opus", displayName: "Opus 5.6" },
    { value: "claude-haiku-5-5", displayName: "Haiku 5.5" },
    { value: "claude-opus-4-8", displayName: "Opus 4.8" },
    { value: "legacy", displayName: "Haiku 4.5" },
  ]
  console.log(JSON.stringify({
    type: "control_response",
    response: { subtype: "success", request_id: request.request_id, response: { models } },
  }))
})
`,
  )
  await writeFile(
    join(profile.dir, "codex"),
    `#!/bin/sh
echo '{"models":[{"slug":"gpt-6.3-astra"},{"slug":"gpt-6.2-sol"},{"slug":"gpt-5.3-codex"}]}'
`,
  )
  await writeFile(
    join(profile.dir, "agy"),
    `#!/bin/sh
if [ "$1" = models ]; then
echo 'gemini-neon-high Gemini Neon (High)'
echo 'gemini-neon-medium Gemini Neon (Medium)'
echo 'orchestrator-carbon Orchestrator (Carbon)'
echo 'claude-opus-5-5-low Claude Opus 5.5 (Low)'
exit 0
fi
echo "$*" >> '${join(profile.dir, "agy.log")}'
exec cat
`,
  )
  const log = join(profile.dir, "agy.log")
  await writeFile(log, "")
  const page = await profile.launch()
  const connection = connectServer(profile.dir)
  try {
    await connection.client.settings.updateAgents.mutate({
      launchDefaults: { codex: { model: "gpt-5.3-codex" }, gemini: { effort: "high" } },
    })
  } finally {
    connection.close()
  }
  await page.getByTestId("project-item").click()
  await page.getByTestId("central-new-agent").click()
  const dialog = page.getByTestId("new-agent-dialog")
  const model = dialog.getByTestId("start-model")
  const choose = async (agent: string, expected: string[]) => {
    await dialog.getByLabel(agent).locator("..").click()
    await expect
      .soft(model.locator("option"))
      .toHaveText(["Settings default", ...expected, "Custom"])
  }
  await choose("Claude Code", ["Default (recommended)", "Opus 5.6", "Haiku 5.5"])
  await expect
    .soft(dialog.getByTestId("start-branch").locator("option"))
    .toHaveText(["Current branch main"])
  await choose("Codex", ["Astra 6.3", "Sol 6.2", "GPT 5.3 Codex"])
  await expect.soft(model).toHaveValue("gpt-5.3-codex")
  await choose("Gemini", ["Gemini Neon", "Orchestrator (Carbon)"])
  // The model id sets the effort, so the Settings effort must not be sent with it.
  await model.selectOption({ label: "Gemini Neon" })
  const effort = dialog.getByTestId("start-effort")
  await expect(effort.locator("option")).toHaveText(["medium", "high"])
  await expect(effort).toHaveValue("high")
  await effort.selectOption("medium")
  await dialog.getByRole("button", { name: "Start agent" }).click()
  await expect(dialog).toBeHidden()
  const launched = () => readFile(log, "utf8")
  await expect.poll(launched).toContain("--model gemini-neon-medium")
  expect(await launched()).not.toContain("--effort")
})
