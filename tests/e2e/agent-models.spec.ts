import { writeFile } from "node:fs/promises"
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
echo 'gemini-neon-high Gemini Neon (High)'
echo 'orchestrator-carbon Orchestrator (Carbon)'
echo 'claude-opus-5-5-low Claude Opus 5.5 (Low)'
`,
  )
  const page = await profile.launch()
  const connection = connectServer(profile.dir)
  try {
    await connection.client.settings.updateAgents.mutate({
      launchDefaults: { codex: { model: "gpt-5.3-codex" } },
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
  await choose("Codex", ["gpt-6.3-astra", "gpt-6.2-sol"])
  await expect.soft(dialog.getByTestId("start-custom-model")).toHaveValue("gpt-5.3-codex")
  await choose("Gemini", ["Gemini Neon (High)", "Orchestrator (Carbon)"])
})
